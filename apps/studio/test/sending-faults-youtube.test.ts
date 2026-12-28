import { itsFaults } from "./helpers/sending-story.js";

// The machine and the network go wrong at every point (PRD FR-PO-6, FR-PO-7).
// A file for each platform, so that they run at the same time.
itsFaults("youtube_shorts");
