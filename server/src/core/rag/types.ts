/** A document a domain provides for retrieval. */
export interface RagDocument {
  /** Stable and unique within the domain, e.g. "returns" or "park-74-getting-there". */
  id: string;
  title: string;
  /** Plain text or Markdown. Long documents are split into chunks. */
  text: string;
  /** Where the answer can link to, if anywhere. */
  url?: string | null;
}

/** Loads documents: from files, a database, a CMS, an API… */
export type DocumentSource = () => Promise<RagDocument[]>;

/** A domain's retrieval setup. Add it as `rag` on the domain. */
export interface RagConfig {
  sources: DocumentSource[];
  /** Where the built index is kept, e.g. new URL("./rag-index.json", import.meta.url). */
  indexFile: URL;
  /** Tells the model what's in the documents and when to search them. */
  description: string;
  /** What the web app shows while searching. Default "Searching documents". */
  label?: string;
  /** Default "search_documents". */
  toolName?: string;
  /** How many chunks a search returns by default. Default 5. */
  topK?: number;
  chunking?: { maxChars?: number; overlapChars?: number };
}

/** A piece of a document, as indexed and searched. */
export interface Chunk {
  id: string;
  docId: string;
  title: string;
  /** The headings above this chunk, e.g. "Returns › Used items". */
  heading: string;
  url: string | null;
  text: string;
  /** A hash of the text and title, so unchanged chunks keep their embedding when re-indexing. */
  hash: string;
}
