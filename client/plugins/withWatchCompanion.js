const fs = require('fs');
const path = require('path');
const {
  withDangerousMod,
  withXcodeProject,
  withEntitlementsPlist,
} = require('@expo/config-plugins');

const WATCH_TARGET = 'PaddleERGWatch';
const WATCH_BUNDLE = 'com.paddleerg.app.watchkitapp';
const WATCH_FOLDER = 'PaddleERGWatch';
const SOURCE_FILES = [
  'PaddleERGWatchApp.swift',
  'WatchWorkoutManager.swift',
  'ContentView.swift',
];

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else fs.copyFileSync(src, dest);
  }
}

function watchBuildSettings(config, infoPlist, entitlements) {
  const settings = {
    CLANG_ENABLE_MODULES: 'YES',
    CODE_SIGN_ENTITLEMENTS: entitlements,
    CODE_SIGN_STYLE: 'Automatic',
    CURRENT_PROJECT_VERSION: config.ios?.buildNumber || '1',
    GENERATE_INFOPLIST_FILE: 'NO',
    INFOPLIST_FILE: infoPlist,
    LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks"',
    MARKETING_VERSION: config.version || '1.0.0',
    PRODUCT_BUNDLE_IDENTIFIER: WATCH_BUNDLE,
    PRODUCT_NAME: WATCH_TARGET,
    SDKROOT: 'watchos',
    SKIP_INSTALL: 'YES',
    SUPPORTED_PLATFORMS: '"watchos watchsimulator"',
    SWIFT_VERSION: '5.0',
    TARGETED_DEVICE_FAMILY: '4',
    WATCHOS_DEPLOYMENT_TARGET: '10.0',
  };
  if (config.ios?.appleTeamId) settings.DEVELOPMENT_TEAM = config.ios.appleTeamId;
  return settings;
}

function sanitizeProject(project) {
  const refs = project.pbxFileReferenceSection();
  for (const key of Object.keys(refs)) {
    const item = refs[key];
    if (!item || typeof item !== 'object') continue;
    for (const field of ['fileEncoding', 'lastKnownFileType', 'explicitFileType']) {
      if (item[field] === undefined || item[field] === 'undefined') delete item[field];
    }
  }
}

function applyWatchSettings(project, config) {
  const infoPlist = `${WATCH_FOLDER}/Info.plist`;
  const entitlements = `${WATCH_FOLDER}/PaddleERGWatch.entitlements`;
  const settings = watchBuildSettings(config, infoPlist, entitlements);
  const configurations = project.pbxXCBuildConfigurationSection();
  for (const key of Object.keys(configurations)) {
    const item = configurations[key];
    if (!item || typeof item !== 'object' || !item.buildSettings) continue;
    const bundle = String(item.buildSettings.PRODUCT_BUNDLE_IDENTIFIER || '').replace(/"/g, '');
    if (bundle !== WATCH_BUNDLE) continue;
    Object.assign(item.buildSettings, settings);
    delete item.buildSettings.ASSETCATALOG_COMPILER_APPICON_NAME;
    if (!settings.DEVELOPMENT_TEAM) delete item.buildSettings.DEVELOPMENT_TEAM;
  }
}

function correctWatchSourcePaths(project) {
  // The Watch group already has path = PaddleERGWatch. File references must be
  // filenames only; a PaddleERGWatch/ prefix resolves to the missing doubled path.
  const refs = project.pbxFileReferenceSection();
  for (const key of Object.keys(refs)) {
    if (key.endsWith('_comment')) continue;
    const item = refs[key];
    if (!item || typeof item !== 'object' || !item.path) continue;
    const filePath = unquote(item.path);
    for (const file of SOURCE_FILES) {
      if (filePath === `${WATCH_FOLDER}/${file}`) {
        item.path = file;
      }
    }
  }
}

function unquote(value) {
  return String(value || '').replace(/^"(.*)"$/, '$1');
}

function nativeTargetByName(project, name) {
  const targets = project.pbxNativeTargetSection();
  for (const key of Object.keys(targets)) {
    if (key.endsWith('_comment')) continue;
    if (unquote(targets[key].name) === name) {
      return { uuid: key, target: targets[key] };
    }
  }
  return null;
}

function hostAppTarget(project) {
  const targets = project.pbxNativeTargetSection();
  for (const key of Object.keys(targets)) {
    if (key.endsWith('_comment')) continue;
    const name = unquote(targets[key].name);
    const productType = unquote(targets[key].productType);
    if (name !== WATCH_TARGET && productType === 'com.apple.product-type.application') {
      return { uuid: key, target: targets[key] };
    }
  }
  const first = project.getFirstTarget();
  return { uuid: first.uuid, target: first.firstTarget };
}

function ensureDependencySections(project) {
  const objects = project.hash.project.objects;
  // Expo's generated project omits these sections. The xcode library then
  // skips addTargetDependency, so the iPhone target never builds the Watch app.
  if (!objects.PBXContainerItemProxy) objects.PBXContainerItemProxy = {};
  if (!objects.PBXTargetDependency) objects.PBXTargetDependency = {};
}

function hostDependsOnWatch(project, hostUuid, watchUuid) {
  const host = project.pbxNativeTargetSection()[hostUuid];
  const deps = host?.dependencies || [];
  const section = project.hash.project.objects.PBXTargetDependency || {};
  return deps.some((entry) => {
    const uuid = typeof entry === 'string' ? entry : entry.value;
    return section[uuid] && section[uuid].target === watchUuid;
  });
}

function ensureWatchAppDependency(project) {
  const host = hostAppTarget(project);
  const watch = nativeTargetByName(project, WATCH_TARGET);
  if (!host || !watch) return;
  ensureDependencySections(project);
  if (!hostDependsOnWatch(project, host.uuid, watch.uuid)) {
    project.addTargetDependency(host.uuid, [watch.uuid]);
  }
}

function ensureEmbedWatchContent(project) {
  const embedExists = JSON.stringify(project.hash.project.objects).includes('Embed Watch Content');
  if (embedExists) return;
  const host = hostAppTarget(project);
  project.addBuildPhase(
    [`${WATCH_TARGET}.app`],
    'PBXCopyFilesBuildPhase',
    'Embed Watch Content',
    host.uuid,
    'watch2_app',
    '"$(CONTENTS_FOLDER_PATH)/Watch"'
  );
}

function withWatchCompanion(config) {
  config = withEntitlementsPlist(config, (mod) => {
    mod.modResults['com.apple.developer.healthkit'] = true;
    return mod;
  });

  config = withDangerousMod(config, [
    'ios',
    async (mod) => {
      const from = path.join(mod.modRequest.projectRoot, 'targets', 'watch');
      const to = path.join(mod.modRequest.platformProjectRoot, WATCH_FOLDER);
      copyDir(from, to);
      return mod;
    },
  ]);

  config = withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    if (nativeTargetByName(project, WATCH_TARGET)) {
      applyWatchSettings(project, config);
      correctWatchSourcePaths(project);
      ensureEmbedWatchContent(project);
      ensureWatchAppDependency(project);
      sanitizeProject(project);
      return mod;
    }

    ensureDependencySections(project);
    const target = project.addTarget(WATCH_TARGET, 'application', WATCH_FOLDER, WATCH_BUNDLE);
    project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);
    project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);

    const group = project.addPbxGroup([], WATCH_TARGET, WATCH_FOLDER);
    const groups = project.hash.project.objects.PBXGroup;
    const rootKey = project.getFirstProject().firstProject.mainGroup;
    if (groups[rootKey] && Array.isArray(groups[rootKey].children)) {
      groups[rootKey].children.push({ value: group.uuid, comment: WATCH_TARGET });
    }

    for (const file of SOURCE_FILES) {
      project.addSourceFile(file, { target: target.uuid }, group.uuid);
    }
    project.addFramework('HealthKit.framework', { target: target.uuid });
    project.addFramework('SwiftUI.framework', { target: target.uuid });
    project.addFramework('WatchKit.framework', { target: target.uuid });

    ensureEmbedWatchContent(project);
    applyWatchSettings(project, config);
    correctWatchSourcePaths(project);
    ensureWatchAppDependency(project);
    sanitizeProject(project);
    return mod;
  });

  return config;
}

module.exports = withWatchCompanion;
module.exports.ensureWatchAppDependency = ensureWatchAppDependency;
module.exports.correctWatchSourcePaths = correctWatchSourcePaths;
module.exports.applyWatchSettings = applyWatchSettings;
module.exports.WATCH_TARGET = WATCH_TARGET;
module.exports.WATCH_FOLDER = WATCH_FOLDER;
module.exports.SOURCE_FILES = SOURCE_FILES;
