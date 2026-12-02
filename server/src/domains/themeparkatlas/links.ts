import { config } from "./config.js";

// Links are built from the API's slugs, never from model output.
export const parkUrl = (parkSlug: string | null | undefined) =>
  parkSlug ? `${config.siteUrl()}/parks/${encodeURIComponent(parkSlug)}` : null;

export const rideUrl = (parkSlug: string | null | undefined, rideSlug: string | null | undefined) =>
  parkSlug && rideSlug ? `${parkUrl(parkSlug)}/rides/${encodeURIComponent(rideSlug)}` : null;
