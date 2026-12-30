const fs = require('fs');
const os = require('os');
const path = require('path');
const xcode = require('xcode');
const { ensureWatchAppDependency, WATCH_TARGET } = require('../withWatchCompanion');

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
