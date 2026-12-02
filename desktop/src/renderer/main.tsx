import { createRoot } from "react-dom/client";

import { AppRoot } from "./AppRoot";
import "./styles.css";

const container = document.querySelector<HTMLDivElement>("#app");
if (!container) throw new Error("根节点 #app 未找到");

createRoot(container).render(<AppRoot />);
