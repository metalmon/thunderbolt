/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Metadata for a single source collected from tool results.
 * Stored on UIMessageMetadata.sources for the source registry.
 */
export type SourceMetadata = {
  /** 1-based citation number, matches AI's [N] reference; continues across the thread's turns */
  index: number
  /** Full URL of the source */
  url: string
  /** Title of the source page/article (fallback to URL) */
  title: string
  /** Description or summary (from search summary or fetch_content text snippet) */
  description?: string
  /** Image URL if available */
  image?: string | null
  /** Favicon URL if available */
  favicon?: string | null
  /** False when passive images would bypass the search provider's privacy boundary. */
  allowRemoteImages?: boolean
  /** Display name of the website (derived from hostname) */
  siteName?: string
  /** Author of the source content */
  author?: string | null
  /** Publication date of the source */
  publishedDate?: string | null
  /** Which tool produced this source.
   *  Fork: `'attachment'` is not a tool — it is a file the user attached to the turn,
   *  registered in the same numbering so `[N]` means one thing in a reply that cites
   *  both the web and an attachment. See docs/development/attachment-citations.md.
   *
   *  Fork: `'file_search'` is a document found in the user's own folders, registered in
   *  the same numbering for the same reason. See docs/superpowers/specs/
   *  2026-12-22-citing-found-documents-design.md. */
  toolName: 'search' | 'fetch_content' | 'attachment' | 'file_search'
  /** Fork: for `'attachment'` and `'file_search'` sources, the local file the citation
   *  opens in the preview. Absent on web sources, which open their `url` instead. */
  localFileId?: string
}
