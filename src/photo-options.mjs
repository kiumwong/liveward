// The one photo switch (#165). Only the exact string "true" with a usable
// ASSETS binding selects the photo catalog; anything else keeps the bundled
// café and florist photos. Shared by the pilot and signed-in generation, so
// the prompt never offers photos the resolver will not serve.
export const assetsPhotosOptions = (env, url) =>
  env?.ASSETS_PHOTOS_ENABLED === "true" && typeof env.ASSETS?.fetch === "function"
    ? { assets: env.ASSETS, baseUrl: url ? url.href : undefined }
    : null;
