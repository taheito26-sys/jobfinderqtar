// Must stay first: captures the OAuth redirect hash before supabase-js clears it.
import "./lib/oauth-hash";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

createRoot(document.getElementById("root")!).render(<App />);
