const { withAppBuildGradle } = require('expo/config-plugins');

// The release lint check resolves Stripe's optional card-issuing add-on, which needs a private Google
// library that is not on any public server, so the Android build fails. We don't issue cards: skip it. (app.json tells R8 to ignore the same add-on, extraProguardRules.)
const withoutReleaseLint = (config) => withAppBuildGradle(config, (c) => {
  if (!c.modResults.contents.includes('checkReleaseBuilds false')) {
    c.modResults.contents += '\nandroid {\n    lint {\n        checkReleaseBuilds false\n    }\n}\n';
  }
  return c;
});

// app.json holds the settings; this only adds the fix above.
module.exports = ({ config }) => withoutReleaseLint(config);
