import { itsCrashes } from "./helpers/sending-story.js";

// The process ends, and then the owner changes something, at once
// (PRD FR-PO-5 to FR-PO-7). In files of their own, to run at the same time.
itsCrashes("youtube_shorts", 0);
