// app.json holds the settings; this only adds the Firebase file Android push notifications need.
// GOOGLE_SERVICES_JSON = path to google-services.json: an EAS "file" environment variable (sensitive,
// not secret, so local builds can read it). Without it the Android app builds and runs, with no push.
module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
  },
});
