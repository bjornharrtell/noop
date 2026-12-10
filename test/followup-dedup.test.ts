import { expect, test } from "bun:test";
import { sameFollowup } from "../src/cli";

const open = [{ id: "T-H0135", agent: "reviewer", requires: "ios" }, { id: "T-1", agent: "rust-maintainer", requires: "" }];

test("the same device check asked again by a rerun reuses the open followup", () => {
  expect(sameFollowup(open, "reviewer", "ios")?.id).toBe("T-H0135");
  expect(sameFollowup(open, "reviewer", " ios ")?.id).toBe("T-H0135");
  // stored with the repo's cli tag appended by newTask
  expect(sameFollowup([{ id: "T-2", agent: "reviewer", requires: "ios,cli:cargo" }], "reviewer", "iOS")?.id).toBe("T-2");
});

test("different agent, requirement, or a plain code followup is a new task", () => {
  expect(sameFollowup(open, "rust-maintainer", "ios")).toBeUndefined();
  expect(sameFollowup(open, "reviewer", "os:macos")).toBeUndefined();
  expect(sameFollowup(open, "rust-maintainer", "")).toBeUndefined();
});
