import { itsCrashes } from "./helpers/sending-story.js";

// The process ends, and then the owner changes something, with a platform that needs 3 minutes for a film
// (PRD FR-PO-5 to FR-PO-7). In files of their own, to run at the same time.
itsCrashes("youtube_shorts", 3 * 60_000);
