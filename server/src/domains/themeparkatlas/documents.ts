import type { DocumentSource, RagDocument } from "../../core/rag/types.js";
import { allParks, atlas, mapLimited } from "./api.js";
import { parkUrl } from "./links.js";

// ThemePark Atlas's written park guides, as documents for RAG, read from each
// park's page in the API. `npm run rag:index` fetches them all (a few at a
// time); unchanged text keeps its embedding, so re-running it is cheap.

const GUIDE_FIELDS = [
  { field: "Description", key: "about", label: "About the park" },
  { field: "GettingThere", key: "getting-there", label: "Getting there" },
  { field: "Accommodation", key: "where-to-stay", label: "Where to stay" },
  { field: "VisitingWithBabies", key: "babies-and-toddlers", label: "Visiting with babies and toddlers" },
  { field: "OperatingSeason", key: "season", label: "Opening season" },
] as const;

/** Each operating park's guide text: about, getting there, where to stay, babies and toddlers, season. */
export const parkGuides: DocumentSource = async () => {
  const parks = (await allParks()).filter((p) => p.OperatingStatus === "Operating");
  const details = await mapLimited(parks, 6, (p) =>
    atlas<Record<string, unknown>>(`/parks/${encodeURIComponent(p.Slug)}`, 360),
  );
  const docs: RagDocument[] = [];
  parks.forEach((p, i) => {
    const d = details[i];
    if (!d) return;
    const place = [p.City, p.Country].filter(Boolean).join(", ");
    for (const f of GUIDE_FIELDS) {
      const text = typeof d[f.field] === "string" ? (d[f.field] as string).trim() : "";
      if (!text) continue;
      docs.push({
        id: `park-${p.ID}-${f.key}`,
        title: `${p.Name}: ${f.label}`,
        text: `${place ? `${p.Name} is in ${place}.\n\n` : ""}${text}`,
        url: parkUrl(p.Slug),
      });
    }
  });
  return docs;
};
