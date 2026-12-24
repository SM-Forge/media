// @vitest-environment jsdom
import {
  act,
  Component,
  Suspense,
  type ComponentType,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UiProvider } from "../../src/web/ui.js";
import {
  isUpdated,
  lazyPart,
  page,
  useUpdateNotice,
} from "../../src/web/update.js";
import { until } from "./harness.js";

// A tab left open while the Studio is updated (#195): what it has not loaded
// yet is gone from the server.

const MINE = "/assets/index-old.js";
let served: string | Error;
let reload: ReturnType<typeof vi.spyOn>;
let root: Root;
let box: HTMLElement;

beforeEach(() => {
  document.head.innerHTML = `<script type="module" src="${MINE}"></script>`;
  served = MINE;
  vi.stubGlobal("fetch", async () => {
    if (served instanceof Error) throw served;
    return new Response(`<script type="module" src="${served}"></script>`);
  });
  reload = vi.spyOn(page, "reload").mockImplementation(() => undefined);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  document.head.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const gone = (): Promise<ComponentType<object>> =>
  Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

class Caught extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError = (error: Error) => ({ error });
  override render() {
    return this.state.error?.message ?? this.props.children;
  }
}
const show = (Part: ReturnType<typeof lazyPart<object>>) =>
  act(async () =>
    root.render(
      <Caught>
        <Suspense fallback="Loading">
          <Part />
        </Suspense>
      </Caught>,
    ),
  );

test("a part that is there is shown", async () => {
  await show(lazyPart(async () => () => "The preview"));
  await until(() => expect(box.textContent).toBe("The preview"));
  expect(reload).not.toHaveBeenCalled();
});

test("a part an update took away: the page reloads, and shows no error meanwhile", async () => {
  served = "/assets/index-new.js";
  await show(lazyPart(gone));
  await until(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(box.textContent).toBe("Loading");
});

test("where there may be unsaved changes, it only asks", async () => {
  served = "/assets/index-new.js";
  await show(lazyPart(gone, { keep: true }));
  await until(() => expect(box.textContent).toContain("Save your changes"));
  expect(reload).not.toHaveBeenCalled();
  act(() => box.querySelector("button")!.click());
  expect(reload).toHaveBeenCalledTimes(1);
});

test("with a text begun on the page, it only asks too", async () => {
  served = "/assets/index-new.js";
  const comment = document.createElement("textarea");
  comment.value = "Slower here";
  document.body.append(comment);
  await show(lazyPart(gone));
  await until(() => expect(box.textContent).toContain("Save your changes"));
  expect(reload).not.toHaveBeenCalled();
  comment.remove();
});

test("without an update the error is told, and nothing reloads", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  served = new TypeError("the Studio is off");
  await show(lazyPart(gone));
  await until(() => expect(box.textContent).toContain("Failed to fetch"));
  expect(reload).not.toHaveBeenCalled();
});

test("coming back to a tab tells about an update, and only then", async () => {
  const Notice = () => {
    useUpdateNotice();
    return null;
  };
  await act(async () =>
    root.render(
      <UiProvider>
        <Notice />
      </UiProvider>,
    ),
  );
  const comeBack = () =>
    act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise((r) => setTimeout(r, 20));
    });
  await comeBack();
  expect(document.body.textContent).not.toContain("updated");
  served = "/assets/index-new.js";
  await comeBack();
  expect(document.body.textContent).toContain("The Studio was updated");
  const again = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Reload",
  );
  act(() => again!.click());
  expect(reload).toHaveBeenCalledTimes(1);
});

test("a page without a build (the dev server) never counts as old", async () => {
  document.head.innerHTML = "";
  served = "/assets/index-new.js";
  expect(await isUpdated()).toBe(false);
});
