// violation: the server imports the web app
import { App } from "../../web/src/app.ts";

export const leak = typeof App;
