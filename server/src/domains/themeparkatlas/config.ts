// Settings only this domain needs. Both have defaults, so it runs with none.
export const config = {
  /** The public ThemePark Atlas API, which this domain reads everything from. */
  apiUrl: () => (process.env.THEMEPARKATLAS_API_URL?.trim() || "https://api.themeparkatlas.app").replace(/\/$/, ""),
  /** Place search for the trip planner: Open-Meteo's geocoding API, free and with no key. */
  geocodingUrl: () => (process.env.GEOCODING_URL?.trim() || "https://geocoding-api.open-meteo.com").replace(/\/$/, ""),
  /**
   * Driving times for the trip planner: an OSRM server. The default is OSRM's
   * public demo server, which is free but for light use only; for a real
   * project, run your own OSRM or point this at a routing service.
   */
  osrmUrl: () => (process.env.OSRM_URL?.trim() || "https://router.project-osrm.org").replace(/\/$/, ""),
  /** Where links in answers point. */
  siteUrl: () => (process.env.ATLAS_BASE_URL?.trim() || "https://themeparkatlas.app").replace(/\/$/, ""),
};
