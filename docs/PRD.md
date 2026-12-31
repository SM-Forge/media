# PRD — SM-Forge-Media

```yaml
doc: PRD
audience: AI agents (Claude Code, Codex). Human summary: SPEC.md
version: 0.3
date: 2026-12-24
owner: Mustapha-Smail   # sole product owner and approver
companion: TRD.md       # how; this file is what and why
status: APPROVED at CP-0 (2026-12-22); v1.2 scope approved by the owner on 2026-12-24 (#126). ⏳ PHASE0 items wait for the Phase 0 results (TRD §12)
```

## 0. Rules for agents reading this file

- **MUST**, **MUST NOT**, **SHOULD** and **MAY** follow RFC 2119.
- Each requirement has an ID. Cite it in commits, PR descriptions and tests
  (`Implements FR-PL-4`).
- `Release:` tags each requirement. Implement only what the current release
  covers (see ROADMAP.md once it exists).
- `⏳ PHASE0` means the requirement depends on a Phase 0 result. **Do not
  implement it** until TRD §12 records that result.
- `❓ OWNER` means the owner decides. **Do not choose for them.** Ask, or leave
  a TODO that references the ID.
- If a request conflicts with this file, stop and report the conflict. Do not
  resolve it silently.

## 1. Product summary

A single-user studio that produces vertical short videos from a topic, through a
fixed pipeline of steps with optional human approval gates. Users: the owner
only (v1). A commercial multi-user product is a possible future (v2+). Design
for it where §6 says so; do not build for it.

## 2. Glossary (use these exact terms in code, UI and docs)

| Term         | Definition                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------ |
| Channel      | One brand identity in exactly one language, posting to a set of platforms                  |
| Brand kit    | A channel's palette, fonts, caption style, logo, CTA keyword                               |
| STYLE.md     | A channel's measurable style rules, plus a never-do list, derived from reference videos    |
| Library      | A store of reusable items. Two scopes: `global` and `channel`                              |
| Library item | A scene, font, icon, music track, sound effect, caption style, palette or prompt           |
| Scene        | A parametrised Remotion component from the library (TRD §4.4)                              |
| Storyboard   | JSON data describing a video as a timed list of scenes, plus captions and audio (TRD §4.3) |
| Step         | One stage of the pipeline for one video (§3.3)                                             |
| Gate         | The point after a step where the step waits for the owner (manual mode)                    |
| Mode         | `manual` (stop at the gate) or `auto` (pass the gate automatically)                        |
| Publish pack | The final deliverable: MP4, cover image, per-platform post text, hashtags                  |
| Studio       | The web UI and API service, running in the cluster                                         |
| Worker       | The process on the owner's Mac that runs the AI CLIs, voice generation and rendering       |

## 3. Functional requirements

### 3.1 Channels — Release v1

- **FR-CH-1** MUST: create, edit and archive channels. A channel has:
  - `name`
  - `language`: `en` or `fr`, exactly one
  - `platforms`: a subset of `instagram`, `tiktok`, `youtube_shorts`
  - a brand kit
  - a voice
  - an avatar: optional, and v1.1 only
  - STYLE.md
  - a CTA keyword
  - topic sources
  - a default mode per step
  - the most drawings a video may have (FR-SB-6)
- **FR-CH-2** MUST: export a channel to one archive file, and import that file
  back. The archive holds the channel's settings, brand kit, STYLE.md and its
  channel-scoped library items.
  - Acceptance: export, delete, import yields an identical configuration.
  - The archive can move one channel and its bundled files between Studios.
- **FR-CH-6** MUST: delete a channel with all its content, archived or not. Its
  work stops first and nothing new starts. Its videos go in any state, planned
  and posted ones and kept films too, with its topics, references, avatars,
  library items, files and activity. The owner sees what goes and how much
  space comes back, is offered the export first, and types the channel's name.
  - What was posted stays online. Files that something else uses stay.
  - Saved voices no other channel uses are listed, and kept unless the owner
    ticks them: a recorded voice cannot be made again.
  - A deletion that stopped goes on when asked again. Until then the channel
    says that it is being deleted, and cannot be restored.
- **FR-CH-3** SHOULD: generate STYLE.md from 3–5 uploaded reference videos.
  - Input: one frame every 0.5 s, plus a transcript.
  - Output: 15–25 _measurable_ rules (for example "cut every 1.5–2.5 s",
    "≤ 3 caption words on screen"), a never-do list, and the differences
    between the references.
  - The rules MUST instruct "be inspired by, never copy".
- **FR-CH-4** MUST (v1.2): create a channel through a guided wizard: basics,
  references, brand kit, voice and avatar, topic sources and an optional account step. Every value stays
  editable afterwards.
- **FR-CH-5** MUST (v1.2): run FR-CH-3 from the Studio, on uploaded reference
  videos. The owner reviews the generated STYLE.md before the channel uses it.
  Reference videos are third-party content: private storage with an expiry
  date, and never in Git.

### 3.2 Libraries — Release v1

- **FR-LIB-1** MUST: support two scopes, `global` and `channel`. When resolving
  an item, a channel item overrides the global item with the same
  `(kind, key)`.
- **FR-LIB-2** MUST: support these item kinds: `scene`, `font`, `icon`,
  `music`, `sfx`, `caption_style`, `palette`, `prompt`, `drawing` (added by a
  finished video, FR-SB-6). A finished video adds its `sfx` as well (FR-SD-4).
- **FR-LIB-3** MUST: record `source` and `licence` for every non-code item.
  MUST reject `music`, `sfx` and `font` items whose licence does not allow
  commercial use.
- **FR-LIB-4** MUST: version scenes (`key@version`). A storyboard pins the
  versions it uses, so old videos still render.

### 3.3 Pipeline — Release v1

- **FR-PL-1** MUST: start a step once every step it needs is approved. The steps
  are `topic`, `research`, `script`, then `storyboard` and `voice`, which both
  need only the script, then `preview`, which needs both, `thumbnail`, which
  needs the storyboard, `final`, which needs the preview, and `publish_pack`,
  which needs the final and the thumbnail. The storyboard and the voice are made,
  and checked, side by side, in either order; so are the preview and the
  thumbnail. A video from before the thumbnail step that was past its final keeps
  the title card of its pack.
- **FR-PL-2** MUST: store each step's output as an immutable **version**.
  Regenerating a step creates a new version. Older versions are kept until
  their asset TTL expires (TRD §9) or the owner deletes the video's files
  (FR-UI-8).
- **FR-PL-3** MUST: offer these gate actions:
  - `approve`
  - `edit`: the owner edits the output inline; the edit is saved as a new version
  - `regenerate`: takes a comment, which is passed to the agent with its
    previous version; the agent changes what the comment asks for and keeps the
    rest. It is required unless timecoded comments are open (FR-PL-9). The
    voice and the final have no agent to read one: they need none
  - `reject`: ends the video with status `rejected`; also offered, as
    "Discard the video", when a step failed or was stopped

  The thumbnail has its own (V12-99) besides approve, reject and a comment: choose
  one of the three options, also of an older version; change the words of one,
  drawn again without an agent; ask for three others, or variants of one; and,
  after a failure, go on with a plain title card. It cannot be edited.
  All of it works on a finished video too, until it is posted or on its way to a
  platform: the video stays finished, its film and its planned posts stay, and what
  is made again waits for the owner's choice, on auto too.

- **FR-PL-4** MUST: resolve a step's effective mode as follows:
  `step override ?? channel default ?? manual`. The Autopilot writes the modes of
  its videos on them when it starts them (FR-AP-1).
- **FR-PL-5** Replaced by the Autopilot (FR-AP-1, V14-8). A video that ran by itself under
  "Global auto" goes on like that to its end, and the owner is told once.
- **FR-PL-6** MUST: when a step gets a new approved version, redo only the later
  steps that use something that changed. The rest keeps its version, an edit by
  hand included. In auto mode they are redone on their own. A step that was never
  approved, or that has a comment it has not read, is redone, except a voice
  being spoken or waiting for the owner when the new script changes nothing it
  says: it is left as it is. So is a thumbnail that waits when a new storyboard
  changes nothing its option uses. Another thumbnail makes the publish pack again,
  never the film: with its image and the texts it had, and no new approval when the
  pack was approved.
  A step that is retried or regenerated uses the channel's settings as they are
  then, and keeps what the owner asked for. Finished videos do not change, but for
  their thumbnail (FR-PL-3).
- **FR-PL-7** MUST: when the owner opens a gate in manual mode, show the
  inputs, the output, and a diff against the previous version.
- **FR-PL-8** MUST: in auto mode, record the rationale for every choice the
  agent makes (for example which hook it picked), for audit.
- **FR-PL-9** MUST (v1.2): timecoded comments on the preview.
  - The owner adds a comment at the playhead, edits it, resolves it or
    deletes it.
  - A revision passes every open comment, with its timecode, to the agent.
  - Approving with open comments asks for a confirmation first.
- **FR-PL-10** MUST (v1.2): show what a running job is doing: its phase and
  the elapsed time. Show a percentage only when it is measured, never an
  invented one. The owner can cancel a running job. The page of a step that is
  being made shows a scene of it, with the agent at work; it says only what
  the worker reported, and stands still for who asks for less motion.
- **FR-PL-11** MUST (v1.2): the owner sets, for each kind of work an agent does
  (research, script, storyboard, drawings, sounds, thumbnail, publish texts,
  trends, style guide), the model and the effort, for Claude and for Codex, in the Settings.
  - A change counts from the next job, for every channel. A retry and an agent
    that takes over follow it too.
  - The recommended choices are the starting point, and one click brings them
    back. What the owner never changed follows them when they change.
  - Offer only models that the subscriptions include.
- **FR-PL-12** MUST (v1.2): a video can start at a set hour, at most 7 days
  ahead. It exists at once; its research starts then, not before.
  - Until then the owner can start it now, change the hour or discard it.
  - It runs on its own up to its final, whatever the channel's modes, and the
    final waits for the owner. These are the video's own modes (FR-PL-4): the
    owner can change each one.
  - A Studio that was off at the hour starts it when it is back.
  - The worker keeps a Mac from going to sleep by itself while a job runs, and
    in the 12 hours before the hour; also while a usage limit that ends within
    12 hours pauses such a video. A closed lid, or an empty battery, still
    stops the work: the Mac stays open and plugged in.
  - The Studio says what was made in the last night: what is finished, what
    waits, what failed and why.

### 3.4 Topic and research — Release v1 (FR-TP-2 is v1.1)

- **FR-TP-1** MUST: accept a manual topic as free text, a URL, or an app
  reference (a repo URL, or the path of a folder the worker can read). The form
  asks for the URL. A folder in someone's home is refused with the reason: the
  worker cannot read one, on purpose.
- **FR-TP-2** MUST (v1.1): run trend discovery from these sources: Hacker News,
  GitHub Trending, Product Hunt, YouTube search, and RSS feeds. Subreddits
  were dropped by the owner (2026-12-23, V11-01d): Reddit refuses requests
  without an API login, and its Data API terms restrict commercial use.
  - Produce a daily scored list per channel.
  - Remove duplicates against the channel's past videos.
  - Use only free APIs or feeds.
  - The New video dialog offers the chosen channel's 3 best topics that are
    still new (V12-95).
- **FR-TP-3** MUST: for app promos, read the app repo **read-only**. Extract its
  features, benefits, target user and key screens. MUST NOT modify the app repo.
- **FR-RS-1** MUST: produce a research brief: key facts with source URLs, an
  angle, and the claims to avoid. Every number shown in a video MUST trace back
  to a source in the brief, or be worked out from one (FR-SC-6). The research of a video
  the Autopilot began also says whether its sources agree on the main point: two different pages of the brief
  at least (FR-AP-3).
- **FR-RS-2** MUST (v1.2, V12-22): bring back real things a video can show:
  source pages, images, short clips and logos (owner decision, 2026-12-24).
  - Each one MUST keep its source page, its licence and who to credit. The
    licence MUST come from the source's own API, never from the agent.
  - Allowed: public domain, CC0, CC BY, NASA's own media, and a short
    view of a source page as proof, never a press photo or another creator's
    clip, nor a share-alike file (CC BY-SA), which could bind the whole video.
    What cannot be checked is left out, and the brief says why.
  - From V12-36 it looks for 14 to 20 of them, one for each person, place or
    object the facts name when there is one. A small picture is kept for the
    inside of a card, never shown large.
  - The owner can remove any of them at the research gate.
  - V12-53 (owner decision, 2026-12-26): no found footage in which a real
    child (under 18, or in doubt) can be recognised. The research does not
    propose it, and the storyboard, which opens the pictures, leaves it out
    and shows something else. Drawings, statues, paintings, and people from
    behind, far away or too blurred are fine. The agents judge it: of a clip
    the storyboard sees six moments.

### 3.5 Script — Release v1

- **FR-SC-1** MUST: produce 2–3 hook variants. The owner picks one at the gate;
  in auto mode the agent picks one and logs why (FR-PL-8).
- **FR-SC-2** MUST: tell a story whose shape fits the subject (owner decision,
  2026-12-24, for the quality pass, #134; it replaces one default structure for
  every video). The agent chooses from families, never from one model: a story
  shape (a rescue, a mystery, a belief that breaks, a countdown…), a kind of
  hook, and a kind of ending. It says why the shape fits.
  - The hook opens, about 3 s, and the call to action closes, 3–6 s. Between
    them are the sections the chosen story needs, in its order.
  - The families MUST serve very different subjects. A new member MUST NOT be
    written for one subject.
  - A `Structure` section in the channel's STYLE.md fixes one order for all its
    videos. Its other rules on the order of the parts do not bind the story.
- **FR-SC-3** MUST: write in the channel's language. Never mix languages within
  a video.
- **FR-SC-4** MUST (v1.2, V12-23): keep a video away from the channel's last
  ones. It does not use the story shape of the last 3 videos, the kind of hook
  of the last 2, the ending of the last one, or the opening words of a recent
  hook or ending. The worker refuses such a script; the owner's comment or edit wins, and
  the Studio then shows what it repeats.
- **FR-SC-5** MUST (v1.2, V12-23; owner decision, 2026-12-25): ask viewers to
  comment the CTA keyword only when they are sent something for it, and only
  the owner says so, in a comment on the script (until CTA products, #125).
  Every other video ends in its own way: a natural question to the viewer, or a
  last thought that asks for nothing. The scenes and the post texts follow the
  script: no keyword in it, none in them.
  - V12-81 (owner decision, 2026-12-27): a video that sets the viewer a task
    (remember, count, find) may leave its answer to the comments. It asks for it
    once, in the middle or at the end, and promises nothing. The pictures and
    the post texts do not give it away. An option, never a recipe: every other
    question a video opens is answered in it.
- **FR-SC-6** MUST (v1.2, V12-35; owner decision, 2026-12-26): land the story.
  The strongest moment (the answer, the result, the winner, the last step done)
  comes late, and nothing weaker follows it. Two means serve it, and both are
  optional:
  - A number the story turns on and nobody can picture is worked out in the
    viewer's own life. The script says the calculation, the Studio checks it
    against the facts, and the owner sees it at the gate.
  - One silence of about two seconds after a moment that needs to sink in.
  - What is added to help a story MUST serve every kind of video, also those not
    known yet, and step aside where it does not fit: a script without it is as
    valid.
- **FR-SC-7** MUST (v1.2, V12-35): read the script again as a viewer of that kind
  of video before the owner sees it, and correct it once, with a light hand. When
  that fails, a first version that keeps the rules stands.

### 3.6 Storyboard — Release v1

- **FR-SB-1** MUST: output JSON that validates against the Storyboard schema
  (TRD §4.3). If validation fails, retry automatically up to 2 times, then fail
  visibly at the gate.
- **FR-SB-2** MUST: use only scenes that exist in the resolved library. If no
  existing scene fits, use the closest one and file a **scene request**: a
  description that becomes a separate code task and PR. MUST NOT generate
  ad-hoc scene code during a video run.

The rules below come from step 4 of the quality pass (#134, approved by the
owner on 2026-12-25; V12-25 to V12-28).

- **FR-SB-3** MUST: start a scene on a spoken word, and land what is in it (a
  number, a line, a photo, a highlight) on a spoken word. The word is the
  script's own, spoken while the scene is on screen.
- **FR-SB-4** MUST: give a video one look out of `night`, `paper`, `bold` and
  `print`, each with a dark and a light side on grounds of its own. The
  channel's accent, or a darker or lighter shade of it where it could not be
  read, is in every scene (owner decision, 2026-12-27). Never more than three
  scenes in a row on the same side. A **sober** video (deaths, disasters) has
  no shake, no slam and no stamp.
- **FR-SB-5** MUST: show the research's real pictures, clips and pages
  (FR-RS-2) first, and only those. The Studio writes their source on screen
  for as long as they show; no agent can leave it out.
- **FR-SB-6** MUST: when no picture and no scene can show a line, let the agent
  make a **drawing** for it, as data, never as code (ADR-M14). At most two in
  a video, or fewer: each channel has its own limit, none to two (V12-29).
  - Only known shapes and colours get through. Every number in it is in the
    script, and text too small for a phone never shows.
  - The agent gets the research's facts. It then looks at pictures of its own
    drawing and corrects it once.
  - The plan names the scene that takes its place. A drawing that fails, for
    whatever reason, is replaced by it, and the video goes on. A usage limit is
    no failure: the drawing waits for its end, like any step (owner decision,
    2026-12-27).
  - The storyboard's plan is saved before its drawings are made, so the
    channel's next video already differs from it, and a stop loses one drawing
    at most. The owner sees the storyboard once all its drawings are there.
  - When the owner approves the finished video, its drawings join the
    channel's library.
- **FR-SB-7** MUST: let the agent choose the scenes by itself, and check its
  choice instead of trusting it.
  - For timecoded scene comments and corrections, the agent returns the scenes
    it changes, including affected neighbours. The worker keeps the other
    scenes and checks the complete plan. A whole-video comment alone or a new
    script starts with a whole storyboard.
  - It sees the research's pictures before it places a label, a focus or a
    highlight on them.
  - The Studio checks: something changes at least every 1.5 s, unless the shot
    moves by itself; what lands is seen before the cut; the same scene comes at
    most twice; every number on screen is in the script or in the research;
    a quote is somebody's exact words; a source under a number
    that names no site the research read, and a label on something too small to
    see, are told to the agent as remarks (V12-44).
  - Real pictures carry the video (V12-36; owner decision, 2026-12-26). With
    enough of them, one scene in four at most shows nothing real, and never two
    in a row; the same picture comes twice at most. What is asked follows how
    many the research found: a subject with few, or none, makes a valid plan. A
    terminal, a map, a screen or a drawing is the thing itself, not a plain
    card.
  - It looks at stills of its own plan once and corrects it.
  - It knows the look and the scenes of the channel's last videos. A video
    never takes the look of the last two, nor opens like the last one, nor
    shares more than three of its scenes (photos, clips and pages do not
    count). The owner's comment on a new version wins over this.
  - When the real voice leaves a scene no time, the scenes around it take its
    place, and the preview says so. The first and the last scene always stay.

### 3.7 Voice — Release v1

- **FR-VO-1** MUST: support two voice sources: a library AI voice, and the
  owner's cloned voice. From v1.2 the owner chooses either one on any channel.
- **FR-VO-2** MUST: polish every voice output with these filters, in this order:
  1. noise reduction
  2. EQ
  3. remove gaps longer than 0.4 s
  4. loudness normalisation to −14 LUFS integrated

  From v1.2, FR-VO-7 can adjust filters 1 to 3. The order and the loudness
  target stay fixed.

- **FR-VO-3** MUST: when an `fr` channel uses the owner's clone, polish it and
  preserve the owner's accent. Owner decision (2026-12-24, #126): the clone is
  no longer mandatory on `fr` channels.
- **FR-VO-4** MUST: on `en` channels, choose between the owner's clone
  (polished) and the owner's timbre with native English delivery. Make this
  configurable per channel. Owner decision after T1/T2 (2026-12-23, #39):
  the default is the owner's timbre with native English delivery. Owner
  decision for the quality pass (2026-12-24, #134): no clone for now; the
  English voice is a library voice, directed (FR-VO-10). The clone stays
  available.
- **FR-VO-5** MUST: produce word-level timestamps for captions. No word is timed
  inside a silence of the take.
  A pause belongs after the end of a sentence, not after a comma that follows
  it (V12-43).
- **FR-VO-6** MUST (v1.2): clone the owner's voice from the Studio. The owner
  records samples in the browser or uploads them, listens to them, and removes
  them. Samples are personal data (C-PRIV).
- **FR-VO-7** MUST (v1.2): the Voice Lab. The owner types a test sentence,
  changes the settings, and compares the takes side by side.
  - Both sources: speed, pauses, warmth, clarity, noise reduction, and how
    specific words are pronounced.
  - Library voice: which voice speaks.
  - Clone: which sample is the reference; for the native delivery (FR-VO-4),
    which native voice is underneath; for a direct clone, expressiveness,
    stability, and another take with the same settings.
  - Offer only the settings the chosen engine really applies.
- **FR-VO-8** MUST (v1.2): save the settings as a named voice with immutable
  versions, and assign a version to any channel of its language. Existing
  takes and finals never change. A channel export (FR-CH-2) includes the voice
  the channel uses.
- **FR-VO-9** MUST (v1.2): a blind listening test between voices. The labels
  stay hidden until the last vote; the owner can then assign the winner to a
  channel.
- **FR-VO-10** MUST (v1.2, #134): a directed library voice, one that sounds
  human, with energy, and is never over-acted.
  - The script gives each sentence a mood and the pause after it; the voice
    speaks line by line with them, on top of one calm base direction.
  - FR-VO-2 with two differences, after the owner's ear (2026-12-24: "too
    steady and less emotional"): the script's pauses are kept, a breath of
    about half a second before a reveal (longer than any other pause between
    sentences, V12-70) and two seconds after the strongest moment, and the loud and soft of the acting are not evened
    out. A generated voice has no noise to reduce.
  - The voice leaves about half a second before it turns to the viewer,
    relaxed, down to the last word. This short breath replaces any pause the
    script asks for there (V12-40, V12-56, the owner's choice after listening).
  - Speak each line several times. Keep the takes that say the right words,
    then the calmest and most even one.
- **FR-VO-11** MUST (v1.2, #134): a video can have a voice of its own, a saved
  voice or an AI voice; without one it has its channel's.
  - The owner can choose it at any time until the video is finished. A take that
    is being spoken in another voice starts again with the new one.
  - Having the voice spoken again takes no comment. The script and the
    storyboard stay. The same voice then says it in another way, if it can.
  - Show which voice made the take. When the video's voice has changed since,
    say so and offer to speak it again; nothing is made again without a click.

### 3.8 Preview, final and captions — Release v1

- **FR-RD-1** MUST: render the preview client-side in the Studio with Remotion
  Player. MUST NOT render a preview on the server.
- **FR-RD-2** MUST: render the final video to the output spec in TRD §8.
  Once the storyboard and voice are approved, the worker can draw the film's
  pictures while the preview is made or waits for review. Finals go first.
  The final draws any missing scenes and checks the whole film. Asking for a
  new final still draws it in full. A continuous presenter skips the early job.
- **FR-RD-3** MUST: show captions word by word, with the current word
  highlighted. The maximum number of words on screen comes from the channel's
  caption style. Captions, and the words of the scenes, stay inside the platform safe zones (TRD §8). In a
  video with a look (FR-SB-4), a group never runs across the end of a sentence
  or into the next scene, and it leaves when the scene writes the same words
  large. Over the preview and the final, the owner can show what the app of one
  of the channel's platforms covers (Instagram, YouTube Shorts), drawn as plain
  shapes with the channel's name and the video's own text. A channel with none
  of these has a plain frame of the safe zone instead.
- **FR-RD-4** MUST: check the finished film for what a viewer would notice, and
  show the owner what was found, each with its moment (step 6 of the quality
  pass, #134).
  - **A broken film is never posted, in no mode, and no yes gets past it:** the file cannot
    be read to its end, the picture is black, there is no sound while the voice speaks, it
    stops too early, has the wrong length, or a scene is missing. This is measured, without
    an AI. It cannot be approved; the owner has the final made again,
    or the storyboard. A scene that is dark on purpose is not black. A film of the wrong
    size, format or loudness never becomes a final. A film from before this check was not
    measured, and can still be posted; the Autopilot does not post one by itself.
  - **A fault** is repaired once in a video the Autopilot began, if its mode says so
    (FR-AP-3): a word that is not heard, a picture with nothing on it or a part missing, a text
    that is cut off or under the captions, an effect as loud as the voice.
  - **All else found is a remark:** the owner reads it, and it stops nothing. In a video the
    owner began, so is a fault.
  - The words: every word of the script is heard, and nothing else is.
  - The picture: it is never still for long, empty, or missing a part.
  - The text: all of it is large enough, there for long enough, whole, not under
    the captions, and stands out from what is behind it. Credits and web
    addresses are fine print and are left out.
  - The sound: no effect covers the voice, and the voice is even.

#### Sound effects — Release v1.2

- **FR-SD-1** MUST: let the agent choose the few moments of a video where the
  viewer also hears something real, on the finished voice and pictures.
  - It says what is heard, in concrete words, before it sees any library.
  - The worker proposes several recordings for each moment, by ear and by
    title. The agent chooses among them, and may ask once more in other words.
  - When nothing fits, the moment stays silent.
  - V12-81: a sound at the very start comes from the subject itself, or the
    video starts on the voice alone.
  - A video about a death or a disaster gets only real, held-back sounds.
  - A preview is never held up by its sounds: without a library, or when the
    search fails, it comes without them and says so.
- **FR-SD-2** MUST: give what moves on screen its small sounds by fixed rules,
  not by the agent: a scene that comes in, something that lands on its word.
  They keep away from the agent's moments and from one another, and vary
  within a video and between videos.
- **FR-SD-3** MUST: play the same sounds in the preview and in the final video,
  at the same moments and levels, lower while the voice speaks. The whole
  stays inside the output spec (TRD §8).
  - The preview automatically lowers an effect that would cover speech, using
    every recording the owner can swap to. A sound that already passes with
    all its choices keeps its level. Kept sounds are measured against the new
    take when the voice is made again (V12-60).
  - A sound of something that goes on in the picture (a crowd, rain, an engine)
    starts with the picture and lasts as long as it. It stays under the voice,
    and comes up when the voice stops (V12-39).
  - A fitting sound of the video's subject or place can swell quietly under the
    last words of the story and fade under the first words of the ending. A sound
    already running through the breath takes its place. When no sound fits, or
    the owner silences it, a short plain pause remains (V12-56).
  - The same goes for each pause before a reveal, two at most, with a soft
    sound of its own (V12-70), gone soon after the next word starts. No other
    sound starts before that word once it has begun; the sound of the reveal
    stays.
- **FR-SD-4** MUST: let the owner change each sound in the preview, and learn
  from it.
  - They swap it for another of the agent's choices, silence it, or say they
    never want to hear it again. They hear the change at once, and the final
    video follows it.
  - A banned recording is never proposed again, in any video, until the owner
    takes the ban back.
  - Once a video is approved, its sounds join the library with their source and
    licence. The agent then sees that the owner kept them, and for what.
  - A video does not choose again what the channel's last videos played. The
    small sounds of FR-SD-2 may, when there is no other left.
- **FR-SD-6** MUST: a preview made again because something before it changed
  keeps the sounds, and the owner's choices, of what did not change (V12-55).
  Only the rest is chosen anew. A version the owner asks for is chosen anew as a
  whole.
- **FR-SD-5** MUST: when no sound of the library fits a moment, look for one
  online, on Wikimedia Commons, before the moment stays silent.
  - Only a recording whose licence, stated by the source, allows commercial
    use: public domain, CC0 or CC BY. Never a share-alike one.
  - It is downloaded and heard before the agent may choose it.
  - One the owner approves is kept for the next videos. Any other is deleted.
  - When its licence asks to name its maker, the posts of the publish pack do.
  - The search never holds a preview up: a source that is too busy means
    silence.

### 3.9 Publish pack — Release v1

- **FR-PP-1** MUST: offer two downloads, so the MP4 is not stored twice:
  the final MP4 on its own, and a zip containing:
  - the cover, 1080×1920: the chosen thumbnail as PNG and JPEG, or a title card
    as PNG for a video without one
  - post text per platform in `channel.platforms`, within each platform's length
    limit
  - a hashtag set
  - the CTA keyword, when the script asks for it (FR-SC-5)
- **FR-PP-2** MUST: show what each platform gets, one below the other. The text for
  Facebook is written for Facebook: never the Instagram caption again, and without
  hashtags. The owner can change every text, also after the video is posted; what is
  online stays as it is, and the page says so. A platform without a text, as in an
  older pack, gets one from the owner or, when asked, from an agent, which leaves the others
  word for word. A video that is done stays done.

### 3.10 Notifications — Release v1

- **FR-NT-1** MUST: send a Telegram message when:
  - a gate is waiting
  - a video is done
  - a job has failed (after retries, or at once when trying again cannot help)
  - the worker is paused on a usage limit, with the reset time

  A video whose storyboard and voice both wait gets one message, not two; so
  does one whose preview and thumbnail both wait. The second gate is silent unless
  the owner acted on the video since the first.
  For a video of the Autopilot, FR-AP-8 has its own messages in their place.

- Messages MUST contain no secrets. Include the video title and a link to the
  Studio.
- **FR-NT-2** MUST (v1.2): a notification centre in the Studio with the events
  of FR-NT-1 and the calendar reminders (FR-CA-2), read and unread. The
  owner can clear it at once; the activity log keeps every event.

- **FR-NT-3** MUST (v1.3): ask and tell the owner about the posts in Telegram: a
  yes is needed, it goes out unless they stop it, it missed its hour, it failed, it
  could not be stopped, an account wants them or its access ends soon, it is online. Buttons answer: Yes,
  Stop, Post it anyway, Open in the Studio.
  - Only the owner counts, in their own chat.
  - An answer is for the post, the hour, the film, the cover and the text the message
    was about. When one has changed, it does nothing and says so. A Stop wins over a
    Yes that comes with it.
  - The message then says what became of it, and keeps no button that does nothing.
  - Telegram being off or down stops no post. One setting turns these messages and
    the reminders off (FR-CA-2); the notification centre always has them.

### 3.11 Avatar — Release v1.1

- **FR-AV-1** MUST: support one 2D vector avatar per channel, with mouth shapes
  driven by lip-sync data, plus blinking and idle motion.
  - ❓ OWNER: head only, or upper body. From v1.2 the owner sets it per
    channel in the designer (FR-AV-3).
  - The look comes from the brand kit and MUST stay identical across the
    channel's videos.
- **FR-AV-2** MUST: offer avatar scenes as library scenes, so storyboards
  combine the avatar with motion-graphics scenes.
- **FR-AV-3** MUST (v1.2): an avatar designer. The owner sets the framing, skin,
  hair, beard, glasses, outfit, colours, drawing style, motion and presence,
  and sees them live on the channel's real presenter.
  - Looks are versioned. A channel uses a version only once the owner approves
    it; existing finals never change.
  - Two versions can be compared side by side.
  - A new look has black lines. The stage is a checkerboard, as for a
    transparent image; the owner can choose another background, for the stage
    only.

### 3.12 Studio UI — Release v1.2

The owner's UI prototype (outside Git) is the design reference. Follow it
closely, except where this file says otherwise.

- **FR-UI-1** MUST: use the prototype's design system: dark and light themes,
  sidebar, top bar, and a command palette (`⌘K`) for pages and actions.
- **FR-UI-2** MUST: make every page say what is happening, what needs the
  owner, and what to do next. Every page has loading, empty and error states.
- **FR-UI-3** MUST: an Inbox, as the start page, that shows where to look
  first. The video closest to done that needs the owner is on top, with what it
  needs and one button. The other waiting videos and the failures follow, then
  the last finished ones. Beside them: the running jobs and the latest events.
  It can show one channel only, and it says when no worker is connected.
- **FR-UI-4** MUST: an activity log of what happened, when, and who did it (the
  owner, an agent, the worker or the system). It holds no secrets, prompts or
  presigned URLs (NFR-5).
- **FR-UI-5** MUST: a review page with the steps, the output or player, and the
  details side by side, including the step's mode (FR-PL-4), its versions and
  their differences.
- **FR-UI-6** MUST: search the content: titles, topics and script lines.
- **FR-UI-7** MUST: onboarding: a welcome, a guided tour, a setup checklist,
  help, and a sample workspace that is easy to tell from real data and to
  remove.
- **FR-UI-8** MUST: ask before a destructive action, and offer undo where the
  action can be reversed. From Videos or the video page, the owner can
  permanently delete a video in any state after confirming its name. Stop
  its work and remove its steps, comments, notifications and private files.
  Keep shared files, library items, sound bans and the used topic. Alone, a
  planned video must come off the calendar first, and a posted one cannot be
  deleted; both go with their channel (FR-CH-6).
  The Storage page, under Settings, shows what takes the space by channel, video
  and kind, when it expires, and where the total is heading. There the owner
  can delete the files of finished or discarded videos, which stay with their
  texts, and keep a film past its 60 days or let it go. The files of a video
  that is being made, or planned and not posted, are refused.
- **FR-UI-9** MUST NOT: show a page, number or control for a feature that does
  not exist yet (§6).
- **FR-UI-10** MUST: keep the product name in one place, and hard-code nothing
  about the owner.
- **FR-UI-11** MUST: behave as a well-made site: icons, a manifest, a title and
  breadcrumbs for every page, one `h1` per page, and a 404 for a missing file.
  It is private, so every answer tells search engines not to index it.
- **FR-UI-12** MUST (owner decision, 2026-12-27): work on a phone: a window
  under 768 px wide, or a screen under 600 px on its shorter side that a finger
  points at, however it is held (owner decision, 2026-12-31). Other windows keep
  the computer layout, also low ones; what a tablet does instead is in FR-UI-13.
  - Turning the phone keeps what is typed, what is open and the place on the page.
    On its side the bars are lower, and a video's steps stand beside its title.
  - A bar at the bottom, in the owner's order: Inbox and Autopilot with their
    counts, New in the middle as the main button, Calendar, More. The one Stop (FR-AP-3) is
    at the top of every page. More opens the other pages, the theme, the worker's state and help. The bar is
    hidden while a video is open; a back button leads to where one came from.
  - On a video, Approve is always in reach. Everything else one can do with the
    step is behind "Change...".
  - The calendar is a list, day by day. The storyboard is read on a phone, not
    edited by hand.
  - Nothing scrolls the page sideways. Buttons are 44 px or more, fields 16 px
    or more, and no key hints show. Only a video's nine steps with the
    thumbnail step share the width: 43 px each at 390 px, 40 px at 360 px, and
    38 px beside the title on the side of a phone under 768 px long.
- **FR-UI-13** MUST (owner decision, 2026-12-31): work on a tablet, every width
  from 768 px up, and in a low computer window such as 1366 × 650.
  - The windows every page is looked at in, beside the phone's 360 × 640, 390 × 844,
    844 × 390 and 667 × 375: 844 × 390 with a mouse, 768 × 1024, 1024 × 768, 1180 × 820, 1280 × 720, 1366 × 650,
    1440 × 900 and 1920 × 1080.
  - The title, the main button and Stop are always in reach. When room runs out,
    side panels fold, buttons go to the next line and columns leave.
  - On a tablet, a window from 768 to under 1280 px, the two side panels of a
    video's step open over the page, one at a time, each behind its button in
    the row above the step (owner decision, 2026-12-31). Both are closed when a
    page opens. Escape, the button and a tap outside close them. An open panel
    covers the step's buttons too: nobody approves what they cannot see. The
    step's mode is in the Details panel. From 1280 px the panels stand beside
    the page, and stay as the owner left them.
  - The calendar goes by its own room (owner decision, 2026-12-31). Under 900 px
    the week is the phone's list by day, from today on, with the days before it
    behind a button; from 900 px on it has its seven days side by side. The
    chosen post opens as a dialog, and stands beside the week where that leaves
    the seven days their 900 px. What is dragged onto a day there is planned
    in the list with the day's own button, or moved in the post's dialog.
  - Voices and Avatars have the same panels on a tablet. Who speaks, the test
    sentence, the sliders and Save are on the page itself, and so are the
    avatar, Save and Approve. While the look changes in its panel, the avatar
    stands beside it. From 1280 px both panels always stand beside the page.
  - Nothing scrolls the page sideways, nothing is cut, covered or printed over
    something else, and a dialog keeps its title, its Close and its buttons in
    sight.
  - The layout rules are in [DESIGN.md](DESIGN.md).

### 3.13 Calendar — Release v1.2

- **FR-CA-1** MUST: plan a finished video on a day and time for each of its
  channel's platforms, in a week view.
- **FR-CA-2** MUST: send a Telegram reminder when a post is due. An archived
  channel has none, and its posts still to come leave the calendar; both are back
  when it is restored.
- **FR-CA-3** MUST: let the owner mark a post as published, with an optional
  link, also one the Studio was to post.

A post by hand has no yes and no stop: the owner is the one who posts it. What the
Studio posts itself stands in the same calendar, with its hour, its state and the free
hours of the channel (§3.14).

### 3.14 Posting — Release v1.3

The Studio posts finished videos through the official APIs. The only exception
is TikTok through Buffer (owner, 2026-12-30, [ADR-M33](adr/0033-tiktok-through-buffer.md)).
TikTok takes no cover from there: it shows a frame of the opening words.
Built step by step in #364; it is switched on after the test with the real
accounts (#374). Where no account is connected the owner posts by hand (§3.13), and the
pages say who posts where.

- **FR-PO-1** MUST: connect one Instagram account, one Facebook Page, one
  YouTube channel and one TikTok account per channel. Several channels may use
  the same account. In production the owner connects TikTok with a personal
  Buffer key, can reuse it without seeing it and replace it across channels.
  Channels the replacement cannot reach keep their key and are named. Until TikTok is connected
  it stays by hand, with its text and reminder. The channel picture defaults to
  Instagram, then Facebook, then YouTube, then TikTok.
  It survives disconnection. The owner can choose a picture or letters independently
  of the video logo. An account that is lost while a platform still has a video can be
  disconnected anyway, after each video is named with its hour and where to remove it.
  No second one is sent before the owner says that it was removed there, or, after its
  hour, that it is not there.
- **FR-PO-2** MUST: encrypt the access to an account before it is stored, with a
  key that is not in the database. Without the key the Studio works and says that
  accounts cannot be connected. Where a platform names the end of an access, the
  accounts page shows it, the owner is told two days before (page and Telegram), and
  a post planned for later than that says so.
- **FR-PO-3** MUST: give a channel posting hours, by day, in its own time zone. A
  finished video takes the next free one, on every platform of its list with an account at once;
  two videos never share an hour. Platforms without an account are then
  planned at the same hour, by hand. Connecting later leaves these posts by hand.
  Without any account nothing is planned unless the
  owner asks. Changed hours leave planned videos where they are.
- **FR-PO-4** MUST: before a video goes out, wait for the owner's yes (the
  default), or tell them some hours before and post unless they stop it, or
  just post. A video the Autopilot made follows FR-AP-5 instead.
- **FR-PO-5** MUST: stop one post, pause a channel, or stop everything, at once.
  Stopping everything is the one Stop of FR-AP-3.
  A stopped video gives its hour back; a pause keeps every hour. A platform gets a
  video before its hour only if it can be moved and taken back
  there: that follows a stop, a pause, a move and a changed text at once. What it does
  not give back, the owner is told, with the way to do it there. A platform that
  still shows the old for a moment is looked at again first, for two minutes at most.
- **FR-PO-6** MUST: never post a video twice. Before it sends anything again, the
  Studio looks whether it is online; if it cannot tell, it asks the owner. "Post it
  now" puts the video online that a platform has already.
- **FR-PO-7** MUST: after a missed hour, still post by itself within the channel's
  limit (3 hours by default), and ask after that. A refused video is tried once
  more; then the Studio stops, and says why and what to do. It says when it was asleep
  or off over an hour, and since when a platform gives no answer. The film of a video
  it still has to post does not expire.
- **FR-PO-8** MUST: work against simulated platforms in tests and development.
  They can never be on in the live Studio, and the accounts page says which kind is on.
- **FR-PO-9** MUST: tell each platform that a video is made with AI, unless the
  channel's setting says otherwise.
- **FR-PO-10** MUST: keep the story of each post, step by step, on a page of its own.
- **FR-PO-11** MUST: say what stops a platform before its hour: no account, an
  account that wants a new sign-in or may not post, a film that is broken or too long there, a text
  that is missing, too long, or holds a character the platform refuses. Each comes with
  the way to its fix, where there is one. The other platforms go on without it.
- **FR-PO-12** MUST: post only on the platforms of the channel's list, whatever
  accounts are connected. Taking one off stops its open posts and takes back a video that
  waits there; the page says before how many, and after what became of each. What is online
  stays. A save changes only the platforms the owner changed in that window. Put back on the list, a stopped post goes out only when the owner says so. An account
  whose platform is not on the list says that nothing is posted there, and offers to add it.

### 3.15 Statistics — Release v1.3

- **FR-ST-1** MUST: collect the numbers of the posts and the followers of the
  accounts. What a platform does not give is "not given", never zero. A post is read
  every 3 hours for two days, daily for four weeks, then weekly and monthly, for a year.
  TikTok through Buffer is read once a day, all posts of an account together, until a post
  is 30 days old; then the last count stays and is final. Saves, followers and the retention
  curve are not given there, and a post by hand needs its full link, not a short one. A
  post by hand counts once its link is known and the account is connected. When a platform
  is away or stops giving a number, the old one stays, with its time. Reading never gets in
  the way of posting. The numbers outlive the film, and go with the video or the channel.
- **FR-ST-2** MUST: show them per video and per channel. Views of different
  platforms are never added up, and nothing is claimed from too few videos. "Usual" is the
  video in the middle, at the same age, and the page says which age. In the first two days
  it is too early to say; a first comparison comes from 10 videos, the posting hours from 20.
  A video shows one sentence first, then where viewers leave, scene by scene, the first 3
  seconds and all numbers per platform. A channel shows new views per day, its best and
  weakest videos, its followers and its posting hours. TikTok stands beside the others where its
  account is connected or was read: its count at 30 days is named as the final one, and saves,
  followers and where viewers leave are said not to be given there. Each chart can be read with the
  keyboard and has a table. A video whose film is deleted shows the same without pictures.

### 3.16 Database backups — Release v1.2

- **FR-BK-1** MUST: with object storage connected, save a full database backup
  daily and catch up when the Studio starts after a missed backup. Keep copies
  for 14 days. The Settings page shows the last successful backup and explains
  that stored files such as final videos and voice samples are outside it.
  Send one Telegram alert after two days without a successful backup and
  rearm the alert after the next success.
- **FR-BK-2** MUST: restore a backup with one documented command into an empty
  database. Refuse a target that already has tables.

### 3.17 Autopilot — Release v1.4

A channel that chooses its topics, makes its videos and posts them, as far as its mode
allows. Built step by step in #395. A channel can now begin videos by itself when the
owner switches it on. It replaces the switch
"Global auto", which let every step of every video go on alone (V14-8).

- **FR-AP-1** MUST: let the owner switch the Autopilot on for each channel, in one of three
  modes: "Ask me", "Show me first" (recommended) and "Full auto". Every channel starts
  switched off. A mode only presets nine settings; the owner can change each one, sees which
  they changed, and takes that back at once. Another mode puts back what a mode presets and
  keeps the other settings.
- **FR-AP-2** MUST: for all channels together, at most 2 new videos a day (1 to 3), and no
  new one past 70 % of the AI's week (30 to 90 %), unless the owner starts it. A day is
  the owner's: the calendar day in the time zone of the oldest channel with posting hours, so
  a new channel does not move it. A video started by hand does not count, and the overview says how many there were.
- **FR-AP-3** MUST: hold these in every mode, with no setting to switch one off: one Stop; a
  daily maximum; a pause after 3 failures in a row; a broken film is never posted; never the
  same video twice; a sensitive topic never without the owner's yes; every number has a
  source, and the owner decides if sources contradict on the main point; nothing is bought;
  without a connected account no new video, unless the owner posts by hand.
  The Stop is for all channels or for one. It holds searching, making and posting at once;
  what is being made ends, and nothing follows it. It holds videos started by hand before it
  too; what the owner starts after it is made, but not posted. What a platform does not give
  back is named. Only the owner ends it: videos go on where they were, and a post whose hour
  has passed asks. A video failed when a step of it did after its own new tries, or when its film
  still has a fault after its one repair, whether it is left out or the owner is asked; it
  counts once. An AI limit, sleep, no internet, sources that contradict each other, a
  sensitive topic and the owner's No are no failures. A finished video, or the owner
  starting the channel again, sets the count back; a pause stays until the owner ends it. The
  pause stops what the Autopilot starts. The daily topic search (FR-TP-2) goes on: it is a
  setting of the channel, also of one run by hand, and makes no video.
  A fault in a finished film is repaired at most once per video, ever: only the step that
  caused it is made again, held by the Stop, the pause and the AI limits like anything the
  Autopilot begins. If a fault is still there, or a new one, the mode decides: the owner is
  asked, or in Full auto the video is left out. If the sources contradict each other on the
  main point, or it is not clear whether they do, the video waits after its research.
- **FR-AP-4** MUST: write down each decision with its reason in plain words: what it did or
  left out, for which channel, video, topic or hour. The log only grows, and goes with its
  channel.
- **FR-AP-5** MUST: one yes for a finished video. It approves the film, the cover, the texts
  of each platform and the posting at its hour together, on one page, in the Inbox or in
  Telegram. It counts only for exactly what was shown: if anything changed, nothing is
  approved and it asks again. Nor does an answer from before a No count, and trying a refused
  post again is no yes. Once asked, a video waits, whatever is set later. A broken film gets no yes, nor does anything during a Stop.
  "Ask me" and "Show me first" wait for this yes. In Full auto the owner is told some hours
  before (4 by default) and can stop it; it goes out only if that message arrived, else it
  waits for a yes. The first videos of a channel (3 by default, 0 to 10) always wait: until
  that many others the Autopilot made have the owner's yes. Between 22:00 and 07:00 nothing is
  sent; what would be told then is told the evening before. After a missed hour the owner
  chooses the next free hour or now. After a No the video stays and its hour stays empty; to
  change the film, its hour is kept. A video the owner began keeps its gates.
- **FR-AP-6** MUST: show the coming week before the owner saves a setting or switches
  the channel on. For each free posting hour show the topic choices, when making begins,
  what needs the owner and the estimated share of the AI limits. In "Ask me" begin as
  soon as the owner picks. In the other modes begin the night before. By default make
  at most four a week per channel and keep no reserve. A reserve prepares the next
  hours early. After sleep or a restart leave missed hours empty and tell the owner
  in one message about all channels, never at night. Never hurry a check or give two videos the same hour. The owner's changes win.
- **FR-AP-7** MUST: choose topics by the same rules every time: the owner's own ideas first,
  then what was found in the last 7 days, by points (70 or more). Nothing on the "never about"
  list, no subject again within 60 days (also said differently, in another language, or in a
  video made by hand), and not two of the same area in a row. Each topic left out has its reason. If
  nothing fits, it says so and never lowers the bar. A topic is sensitive when it touches death or
  disaster, health, money advice, law, politics or war, an accusation, or children; what is
  unsure or unchecked counts as sensitive too, and so does an own idea.
- **FR-AP-8** MUST: one page shows the Autopilot's day: what waits for the owner, what goes
  out next, the next 7 days, each channel with its switch, the AI limits, and what it did or
  left out and why. The one Stop is beside every page, also on a phone and in the command
  palette. A channel is switched off there at once, and on where its settings are.
  In "Ask me" the owner picks one of the three best topics for an hour, in the Studio or with a
  button in Telegram, names their own, or leaves the hour empty, until 3 hours before it. An
  answer to something that changed does nothing and says so, and so does one that would not be
  carried out. A question that was closed (a stop, a pause, an hour left empty) and is open
  again is asked again. Who was told that they see a video before it goes out always does.
  Each guardrail that stops the Autopilot says what happened, what it means and what the owner
  can do. The owner is told once about each matter (the limits: once for each window that
  is used up), never between 22:00 and 07:00 (a setting of
  the channel). An hour left empty as planned (its maximum of the week, a Stop, a pause, the
  owner) stands only in the log.

## 4. Quality requirements

- **QR-1** The owner approval rate for finals SHOULD reach "post as-is" for
  ≥ 4 out of 5 videos by the end of the quality pass (owner decision
  2026-12-24, #134; it was 9 out of 10 by the end of v1).
- **QR-2** Use redrawn UI mockups. MUST NOT use raw screen recordings, unless
  the owner uploads them as an asset on purpose.
- **QR-3** Respect the channel's STYLE.md rules. A rule violation found at a
  gate is a bug.
- **QR-4** When quality and cost or speed conflict, **quality wins**. Report
  the trade-off to the owner; do not degrade silently.

## 5. Constraints (product level; the technical ones are in TRD §1)

- **C-BUD** Free tools only. A paid service needs an ADR, must keep the total
  ≤ $20/month, and is allowed only after a Phase 0 test showed free quality
  isn't enough.
- **C-AI** LLM work runs **only** through the `claude` and `codex` CLIs, on the
  owner's Claude Pro and ChatGPT Plus subscriptions. MUST NOT add LLM API keys
  or SDK calls in v1.
- **C-VOL** Throughput target: 2 videos/day in total, within the subscription
  usage limits.
- **C-PRIV** Personal data (voice samples, scripts, renders, brand kits) MUST
  NOT enter Git. Every repo is public (platform ADR 0013). Media lives in private
  Cloudflare R2 buckets (TRD §9).
- **C-STORE** Stay within the R2 free tier (10 GB). Any overage counts toward
  C-BUD.
- **C-ACCESS** Private access only: `localhost` in the local stage, Netbird in
  production (TRD §10.1). No authentication in v1. The
  code MUST keep a single place where auth can be added later (TRD §11).

## 6. Explicit non-goals — MUST NOT implement

| Non-goal                                             | Planned               |
| ---------------------------------------------------- | --------------------- |
| Hints from the statistics, full auto posting         | later, unplanned      |
| Comment-to-DM automation                             | never (external tool) |
| Carousels, static posts, long-form, horizontal video | later, unplanned      |
| Multi-user, login, OAuth, billing                    | v2+                   |
| Paid AI, TTS or avatar APIs                          | only through C-BUD    |
| Bulk actions, CSV export                             | later, unplanned      |

## 7. Releases

| Release | Requirements in scope                                                                                                                                                                                                                                                                                                                                                                        |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 0 | None. Feasibility tests only (TRD §12)                                                                                                                                                                                                                                                                                                                                                       |
| v1      | FR-CH-_, FR-LIB-_, FR-PL-_, FR-TP-1, FR-TP-3, FR-RS-1, FR-SC-_, FR-SB-_, FR-VO-_ (FR-VO-4 after Phase 0), FR-RD-*, FR-PP-1, FR-NT-1; not the items marked v1.1 or v1.2. One channel in use                                                                                                                                                                                                   |
| v1.1    | FR-TP-2, FR-AV-*, several channels in use                                                                                                                                                                                                                                                                                                                                                    |
| v1.2    | FR-CH-4 to FR-CH-6, FR-PL-9 to FR-PL-11, FR-VO-6 to FR-VO-11, FR-NT-2, FR-AV-3, `FR-SD-*`, `FR-UI-*` (FR-UI-12, the phone layout, since 2026-12-27; FR-UI-13, the other window sizes, since 2026-12-31), `FR-CA-*`. The quality pass is agreed step by step in #134: a step that changes a requirement updates it here. CTA products (#125) come after it, still to be scoped with the owner |
| v1.3    | `FR-PO-*`, `FR-ST-*` (#364)                                                                                                                                                                                                                                                                                                                                                                  |
| v1.4    | `FR-AP-*` (#395)                                                                                                                                                                                                                                                                                                                                                                             |
| v2      | The non-goals marked v2                                                                                                                                                                                                                                                                                                                                                                      |

## 8. Success metrics

- **SM-1** The owner publishes ≥ 1 studio video per day for 14 consecutive days.
- **SM-2** In manual mode, owner attention is ≤ 15 min per video, measured as
  time spent at the gates.
- **SM-3** No final video needs editing in an external tool.

## 9. Open questions — ❓ OWNER (do not decide)

| ID   | Question                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------- |
| OQ-1 | First channel's name and handle (project name decided: `media`)                                             |
| OQ-2 | English voice approach (FR-VO-4): decided 2026-12-23, native English delivery with the owner's timbre (#39) |
| OQ-3 | Avatar look and framing (FR-AV-1): the owner designs it in the Studio (FR-AV-3)                             |
