import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { TabsIndicator, TabsList, TabsRoot, TabsTab } from "./tabs";

const selector = "button[data-mode]";

/** Attach the registry control while keeping the application's native button handlers. */
export function mountSmoothControls(root: ParentNode) {
  const cleanups: Array<() => void> = [];
  for (const container of root.querySelectorAll<HTMLElement>("[data-smooth-controls]")) {
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(selector)];
    const active = buttons.find((button) => button.getAttribute("aria-pressed") === "true");
    if (buttons.length < 2 || !active?.dataset.mode) continue;

    const focused = buttons.find((button) => button === document.activeElement);
    const island = document.createElement("div");
    island.className = "billon-tabs";
    container.append(island);
    const react = createRoot(island);

    try {
      flushSync(() => react.render(
        <TabsRoot defaultValue={active.dataset.mode} onValueChange={(value) => {
          const button = buttons.find((item) => item.dataset.mode === value);
          queueMicrotask(() => {
            if (!button?.isConnected) return;
            // Let the source action and its normal rerender own the state.
            button.hidden = false;
            button.click();
            if (island.isConnected) button.hidden = true;
          });
        }}>
          <TabsList variant="segment" aria-label={container.getAttribute("aria-label") || "View"}>
            {buttons.map((button) => (
              <TabsTab key={button.dataset.mode} value={button.dataset.mode} disabled={button.disabled}
                data-focus-mode={button.dataset.mode}>
                {button.textContent}
              </TabsTab>
            ))}
            <TabsIndicator />
          </TabsList>
        </TabsRoot>
      ));
      if (!island.querySelector("[role=tablist]")) throw Error("SmoothUI did not render");
      for (const button of buttons) button.hidden = true;
      if (focused) {
        [...island.querySelectorAll<HTMLElement>("[data-focus-mode]")]
          .find((tab) => tab.dataset.focusMode === focused.dataset.mode)?.focus();
      }
      cleanups.push(() => {
        react.unmount();
        island.remove();
        for (const button of buttons) button.hidden = false;
      });
    } catch {
      react.unmount();
      island.remove();
    }
  }
  return () => cleanups.forEach((cleanup) => cleanup());
}
