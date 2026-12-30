const fs = require('fs');
const os = require('os');
const path = require('path');
const xcode = require('xcode');
const {
  applyWatchSettings,
  correctWatchSourcePaths,
  ensureWatchAppDependency,
  SOURCE_FILES,
  WATCH_FOLDER,
  WATCH_TARGET,
} = require('../withWatchCompanion');

const HOST_UUID = '13B07F861A680F5B00A75B9A';
const WATCH_UUID = '24B26161C32542A3BD809F90';

function expoLikeProjectWithoutDependencySections() {
  return `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 54;
	objects = {
/* Begin PBXNativeTarget section */
		${HOST_UUID} /* paddleerg */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 13B07F931A680F5B00A75B9A;
			buildPhases = (
			);
			buildRules = (
			);
			dependencies = (
			);
			name = paddleerg;
			productName = paddleerg;
			productReference = 13B07F961A680F5B00A75B9A;
			productType = "com.apple.product-type.application";
		};
		${WATCH_UUID} /* "PaddleERGWatch" */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 1B91892DCF90413EBABD0908;
			buildPhases = (
			);
			buildRules = (
			);
			dependencies = (
			);
			name = "PaddleERGWatch";
			productName = "PaddleERGWatch";
			productReference = 061EA47F4E0F4FDA95E2F3F2;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */
/* Begin PBXProject section */
		83CBB9F71A601CBA00E9B192 /* Project object */ = {
			isa = PBXProject;
			buildConfigurationList = 83CBB9FA1A601CBA00E9B192;
			compatibilityVersion = "Xcode 3.2";
			mainGroup = 83CBB9F61A601CBA00E9B192;
			targets = (
				${HOST_UUID} /* paddleerg */,
				${WATCH_UUID} /* "PaddleERGWatch" */,
			);
		};
/* End PBXProject section */
	};
	rootObject = 83CBB9F71A601CBA00E9B192 /* Project object */;
}
`;
}

function parseProject(contents) {
  const file = path.join(os.tmpdir(), `paddleerg-watch-${process.pid}-${Date.now()}.pbxproj`);
  fs.writeFileSync(file, contents);
  const project = xcode.project(file);
  project.parseSync();
  fs.unlinkSync(file);
  return project;
}

describe('Watch companion Xcode dependency', () => {
  test('makes the iPhone target depend on PaddleERGWatch when Expo omitted dependency sections', () => {
    const project = parseProject(expoLikeProjectWithoutDependencySections());
    expect(project.hash.project.objects.PBXTargetDependency).toBeUndefined();
    expect(project.pbxNativeTargetSection()[HOST_UUID].dependencies).toEqual([]);

    ensureWatchAppDependency(project);

    const written = project.writeSync();
    expect(written).toContain('PBXTargetDependency');
    expect(written).toContain('PBXContainerItemProxy');
    expect(written).toContain(WATCH_TARGET);

    const host = project.pbxNativeTargetSection()[HOST_UUID];
    expect(host.dependencies).toHaveLength(1);
    const dependency = project.hash.project.objects.PBXTargetDependency[host.dependencies[0].value];
    expect(dependency.target).toBe(WATCH_UUID);
  });

  test('does not add a second Watch dependency on a later prebuild', () => {
    const project = parseProject(expoLikeProjectWithoutDependencySections());
    ensureWatchAppDependency(project);
    ensureWatchAppDependency(project);
    expect(project.pbxNativeTargetSection()[HOST_UUID].dependencies).toHaveLength(1);
  });
});

function doubledWatchSourceProject() {
  const fileRefs = SOURCE_FILES.map((file, index) => {
    const uuid = `AAA00000000000000000000${index}`;
    return `		${uuid} /* ${file} */ = {isa = PBXFileReference; name = "${file}"; path = "${WATCH_FOLDER}/${file}"; sourceTree = "<group>"; lastKnownFileType = sourcecode.swift; };`;
  }).join('\n');
  return `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 54;
	objects = {
/* Begin PBXFileReference section */
${fileRefs}
/* End PBXFileReference section */
/* Begin PBXGroup section */
		BBB000000000000000000001 /* PaddleERGWatch */ = {
			isa = PBXGroup;
			children = (
			);
			name = PaddleERGWatch;
			path = PaddleERGWatch;
			sourceTree = "<group>";
		};
/* End PBXGroup section */
/* Begin XCBuildConfiguration section */
		CCC000000000000000000001 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				PRODUCT_BUNDLE_IDENTIFIER = "com.paddleerg.app.watchkitapp";
				ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
				INFOPLIST_FILE = PaddleERGWatch/Info.plist;
			};
			name = Debug;
		};
/* End XCBuildConfiguration section */
	};
	rootObject = 83CBB9F71A601CBA00E9B192 /* Project object */;
}
`;
}

describe('Watch companion source paths', () => {
  test('rewrites doubled Watch source paths so they resolve inside the copied folder', () => {
    const project = parseProject(doubledWatchSourceProject());
    const refs = project.pbxFileReferenceSection();
    for (const file of SOURCE_FILES) {
      const match = Object.values(refs).find(
        (item) => item && typeof item === 'object' && String(item.name || '').replace(/"/g, '') === file
      );
      expect(String(match.path).replace(/"/g, '')).toBe(`${WATCH_FOLDER}/${file}`);
    }

    correctWatchSourcePaths(project);

    const written = project.writeSync();
    for (const file of SOURCE_FILES) {
      expect(written).not.toContain(`path = "${WATCH_FOLDER}/${file}"`);
      expect(written).toContain(file);
    }
    const corrected = project.pbxFileReferenceSection();
    for (const file of SOURCE_FILES) {
      const match = Object.values(corrected).find(
        (item) => item && typeof item === 'object' && String(item.name || '').replace(/"/g, '') === file
      );
      expect(String(match.path).replace(/"/g, '')).toBe(file);
    }
  });

  test('keeps Watch Info.plist and entitlements on project-relative paths that prebuild copies', () => {
    const project = parseProject(doubledWatchSourceProject());
    applyWatchSettings(project, { version: '1.0.0', ios: { buildNumber: '1' } });
    const configs = project.pbxXCBuildConfigurationSection();
    const watchConfig = Object.values(configs).find(
      (item) => item && typeof item === 'object' && item.buildSettings
    );
    expect(watchConfig.buildSettings.INFOPLIST_FILE).toBe(`${WATCH_FOLDER}/Info.plist`);
    expect(watchConfig.buildSettings.CODE_SIGN_ENTITLEMENTS).toBe(
      `${WATCH_FOLDER}/PaddleERGWatch.entitlements`
    );
    expect(watchConfig.buildSettings.ASSETCATALOG_COMPILER_APPICON_NAME).toBeUndefined();
  });
});
