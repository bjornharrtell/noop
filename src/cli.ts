// Not part of the app: the server's entry before it moved to backend/. Machines installed until then have a background
// service that starts this path (systemd, launchd, Task Scheduler, guests), and an update does not rewrite it.
import { run } from "../backend/src/cli";

await run();
