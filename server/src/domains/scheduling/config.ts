// Settings only this domain needs. Both are optional: the free Open-Meteo API
// needs no key. For commercial use, Open-Meteo's paid plans use
// https://customer-api.open-meteo.com and an API key.
export const config = {
  openMeteoUrl: () => (process.env.OPEN_METEO_URL?.trim() || "https://api.open-meteo.com").replace(/\/$/, ""),
  openMeteoApiKey: () => process.env.OPEN_METEO_API_KEY?.trim() || null,
};
