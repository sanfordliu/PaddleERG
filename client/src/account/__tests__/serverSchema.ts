interface Schema {
  parse: (value: unknown) => any;
}

/**
 * The server's own checks, so these tests fail when the app and the API stop matching. Loaded with
 * require because the server's Node types do not fit the app's type check.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const schema = require('../../../../server/src/account/schema');

export const workoutUpload: Schema = schema.workoutUpload;
export const samplesUpload: Schema = schema.samplesUpload;
