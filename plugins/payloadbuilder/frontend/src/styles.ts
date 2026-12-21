import payloadbuilder from "./payloadbuilder.css";

const STYLE_ELEMENT_ID = "queryeer-payloadbuilder-styles";

/** Adds the plugin's styles to the page, once: esbuild bundles each .css file as text. */
export function injectStyles(): void {
  if (document.getElementById(STYLE_ELEMENT_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = [payloadbuilder].join("\n");
  document.head.appendChild(style);
}
