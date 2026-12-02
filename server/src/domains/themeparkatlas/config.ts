// Settings only this domain needs. Both have defaults, so it runs with none.
export const config = {
  /** The public ThemePark Atlas API, which this domain reads everything from. */
  apiUrl: () => (process.env.THEMEPARKATLAS_API_URL?.trim() || "https://api.themeparkatlas.app").replace(/\/$/, ""),
  /** Where links in answers point. */
  siteUrl: () => (process.env.ATLAS_BASE_URL?.trim() || "https://themeparkatlas.app").replace(/\/$/, ""),
};
