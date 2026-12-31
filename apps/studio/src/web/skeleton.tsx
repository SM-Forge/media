import type { CSSProperties, ReactNode } from "react";
import { usePageHead } from "./ui.js";

// What a page shows while it loads: its own shape (PRD FR-UI-2), made of the
// page's own layout classes, so nothing jumps when the content arrives.

/** One grey block: a line of text by default. */
function B({
  w = "100%",
  h = 11,
  r,
  className = "",
}: {
  w?: number | string;
  h?: number | string;
  r?: number | string;
  className?: string;
}) {
  const style: CSSProperties = { width: w, height: h };
  if (r !== undefined) style.borderRadius = r;
  return <span className={`sk ${className}`} style={style} />;
}

const times = (n: number, one: (i: number) => ReactNode) =>
  Array.from({ length: n }, (_, i) => one(i));
/** Lines of different lengths, the same ones on every load. */
const vary = (i: number, from: number, by: number) =>
  `${from + ((i * 17) % by)}%`;

/** A title over a smaller line. */
const Lines = ({ i = 0 }: { i?: number }) => (
  <div className="sk-lines">
    <B w={vary(i, 45, 35)} h={12} />
    <B w={vary(i + 3, 25, 25)} h={9} />
  </div>
);

const Rows = ({
  n,
  lead,
  end,
}: {
  n: number;
  lead?: ReactNode;
  end?: number;
}) =>
  times(n, (i) => (
    <div key={i} className="sk-row">
      {lead}
      <Lines i={i} />
      {end && <B w={end} h={18} r={9} />}
    </div>
  ));

const Card = ({
  title = 110,
  children,
}: {
  title?: number;
  children: ReactNode;
}) => (
  <div className="card">
    <div className="card-head">
      <B w={title} h={12} />
    </div>
    {children}
  </div>
);

const Toolbar = ({ left = 210, right }: { left?: number; right: number[] }) => (
  <div className="toolbar">
    <B w={left} h={28} r={7} />
    <div className="actions">
      {right.map((w, i) => (
        <B key={i} w={w} h={28} r={7} />
      ))}
    </div>
  </div>
);

const Fields = ({ n }: { n: number }) => (
  <div className="card-body">
    {times(n, (i) => (
      <div key={i} className="sk-lines">
        <B w={vary(i, 18, 14)} h={10} />
        <B h={30} r={7} />
      </div>
    ))}
  </div>
);

const poster = <B w={30} h={48} r={5} />;
const round = <B w={26} h={26} r={7} />;

const VideoRows = () => (
  <div className="card">
    {times(7, (i) => (
      <div key={i} className="sk-row">
        {poster}
        <Lines i={i} />
        <B w={90} />
        <B w={110} h={8} />
        <B w={84} h={18} r={9} />
      </div>
    ))}
  </div>
);

/** The steps, or the list, at the left of a page in three parts. */
const Rail = ({ n, node }: { n: number; node: ReactNode }) => (
  <aside className="rail">
    <div className="rail-head sk-lines">
      <B w="75%" h={14} />
      <B w="50%" h={10} />
    </div>
    <div className="sk-list">
      {times(n, (i) => (
        <div key={i}>
          {node}
          <Lines i={i} />
        </div>
      ))}
    </div>
  </aside>
);

const Details = ({ blocks }: { blocks: number[] }) => (
  <aside className="details">
    {blocks.map((h, i) => (
      <section key={i} className="sk-lines">
        <B w="35%" h={10} />
        <B h={h} r={7} />
      </section>
    ))}
  </aside>
);

const Player = () => (
  <div className="player-wrap">
    <div className="monitor">
      <div className="screen">
        <B h="100%" r={10} />
      </div>
      <B h={28} r={5} />
      <div className="sk-inline">
        <B w={32} h={32} r="50%" />
        <B w={90} />
      </div>
    </div>
    <div className="sk-lines">
      <B w={90} h={12} />
      <B h={30} r={7} />
      <B w={90} h={12} className="sk-gap" />
      <B h={96} r={10} />
      <B w={70} h={12} className="sk-gap" />
      {times(7, (i) => (
        <B key={i} h={22} />
      ))}
    </div>
  </div>
);

const Stage = ({ children }: { children: ReactNode }) => (
  <section className="stage">
    <div className="stage-head">
      <B w={140} h={13} />
    </div>
    <div className="stage-body">{children}</div>
  </section>
);

const Tiles = ({ n, h }: { n: number; h: number }) => (
  <div className="avatar-picks">
    {times(n, (i) => (
      <B key={i} h={h} r={9} />
    ))}
  </div>
);

const SHAPES = {
  /** A list in a card, as in a dialog or a tab. */
  rows: () => <Rows n={3} />,
  field: () => <B h={30} r={7} />,
  inbox: () => (
    <>
      <div className="inbox-cols">
        <div>
          <div className="next">
            <B w={112} h={199} r={6} />
            <div className="sk-lines">
              <B w="30%" h={10} />
              <B w="70%" h={20} />
              <B w="45%" />
              <B w={130} h={36} r={7} />
            </div>
          </div>
          <div className="card">
            <Rows n={3} lead={poster} end={60} />
          </div>
        </div>
        <div>
          <Card title={80}>
            <Rows n={2} lead={round} />
          </Card>
          <Card title={56}>
            <Rows n={5} end={34} />
          </Card>
        </div>
      </div>
    </>
  ),
  activity: () =>
    [5, 4].map((n) => (
      <div key={n} className="sk-day">
        <B w={70} h={10} />
        <Rows n={n} lead={round} end={34} />
      </div>
    )),
  calendar: () => (
    <>
      <Toolbar right={[130]} />
      <div className="cal-cols">
        <div className="week">
          {times(7, (d) => (
            <div key={d} className="day">
              <header>
                <B w={48} h={15} />
              </header>
              <div>
                {times(1 + (d % 3), (i) => (
                  <B key={i} h={82} r={7} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="card cal-side">
          <Fields n={3} />
        </div>
      </div>
    </>
  ),
  channels: () => (
    <div className="channel-cards">
      {times(4, (i) => (
        <div key={i} className="channel-card">
          <B h={96} r={0} />
          <div className="channel-text sk-lines">
            <B w={vary(i, 45, 25)} h={14} />
            <B w="35%" h={9} />
            <B w="80%" className="sk-gap" />
          </div>
        </div>
      ))}
    </div>
  ),
  channel: () => (
    <>
      <div className="tabs sk-tabs">
        {times(8, (i) => (
          <B key={i} w={58 + ((i * 17) % 24)} h={12} />
        ))}
      </div>
      <div className="channel-cols">
        <Card>
          <Fields n={4} />
        </Card>
        <Card title={80}>
          <Fields n={2} />
        </Card>
      </div>
    </>
  ),
  videos: () => (
    <>
      <Toolbar left={300} right={[130, 110, 64]} />
      <VideoRows />
    </>
  ),
  videoRows: VideoRows,
  videoGrid: () => (
    <div className="grid-v">
      {times(10, (i) => (
        <div key={i} className="sk-lines">
          <span className="sk sk-poster" />
          <B w={vary(i, 60, 30)} h={12} />
          <B w="45%" h={9} />
        </div>
      ))}
    </div>
  ),
  topics: () => (
    <div className="card">
      {times(6, (i) => (
        <div key={i} className="topic">
          <B w={40} h={30} r={7} />
          <div className="sk-lines">
            <B w={vary(i, 50, 35)} h={13} />
            <B w={vary(i + 2, 25, 20)} h={9} />
            <B w={vary(i + 4, 65, 25)} />
          </div>
          <B w={104} h={28} r={7} />
        </div>
      ))}
    </div>
  ),
  library: () => (
    <div className="card">
      <Rows n={7} end={70} />
    </div>
  ),
  scenes: () => (
    <div className="scenes">
      {times(8, (i) => (
        <div key={i} className="card">
          <B h={224} r={0} />
          <div className="scene-text sk-lines">
            <B w={vary(i, 45, 30)} h={12} />
            <B w="85%" h={9} />
          </div>
        </div>
      ))}
    </div>
  ),
  settings: () =>
    [2, 3, 2].map((n, i) => (
      <Card key={i}>
        <Rows n={n} lead={<B w={18} h={18} />} end={96} />
      </Card>
    )),
  blindTest: () => (
    <>
      <Card>
        <Rows n={4} lead={<B w={14} h={14} r={4} />} />
      </Card>
      <Card title={130}>
        <div className="blind-lines">
          {times(3, (i) => (
            <B key={i} h={30} r={7} />
          ))}
        </div>
      </Card>
    </>
  ),
  references: () => (
    <>
      <Card>
        <Rows n={3} lead={poster} end={70} />
      </Card>
      <Card title={90}>
        <Fields n={2} />
      </Card>
    </>
  ),
  choices: () => (
    <div className="choices">
      {times(4, (i) => (
        <B key={i} w={150} h={42} r={7} />
      ))}
    </div>
  ),
  review: () => (
    <div className="review">
      <Rail n={8} node={<B w={22} h={22} r="50%" />} />
      <Stage>
        <Player />
      </Stage>
      <Details blocks={[60, 90, 70]} />
    </div>
  ),
  player: Player,
  voice: () => (
    <div className="review lab">
      <Rail n={6} node={<B w={30} h={30} r={8} />} />
      <Stage>
        <div className="sk-lines">
          <B w={120} h={13} />
          <Tiles n={6} h={46} />
          <B w={150} h={13} className="sk-gap" />
          <B h={70} r={9} />
          <B w={90} h={13} className="sk-gap" />
          {times(3, (i) => (
            <B key={i} h={64} r={9} />
          ))}
        </div>
      </Stage>
      <Details blocks={[30, 30, 90, 60]} />
    </div>
  ),
  avatar: () => (
    <div className="review lab avatar-lab">
      <Rail n={3} node={<B w={34} h={34} r={9} />} />
      <Stage>
        <span className="sk avatar-screen" />
        <div className="sk-lines">
          <B w={260} h={26} r={7} className="sk-gap" />
          <B w={90} h={13} className="sk-gap" />
          <Tiles n={6} h={84} />
          <B w={120} h={13} className="sk-gap" />
          <Tiles n={6} h={84} />
        </div>
      </Stage>
      <Details blocks={[60, 90, 90, 60]} />
    </div>
  ),
} satisfies Record<string, () => ReactNode>;

export type Shape = keyof typeof SHAPES;

/** These bring their own frame: they fill the page to its edges. */
const FULL: readonly Shape[] = ["review", "voice", "avatar"];

export function Skeleton({ shape = "rows" }: { shape?: Shape }) {
  const Of = SHAPES[shape];
  return (
    <div
      className={`skeleton${FULL.includes(shape) ? " full" : ""}`}
      aria-busy="true"
      data-shape={shape}
    >
      <span className="sr-only">Loading…</span>
      <div aria-hidden="true">
        <Of />
      </div>
    </div>
  );
}

/** A page in three parts has no title of its own while it loads. */
export function LoadingPage({ title, shape }: { title: string; shape: Shape }) {
  usePageHead(title);
  return <Skeleton shape={shape} />;
}
