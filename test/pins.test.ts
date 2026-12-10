import { expect, test } from "bun:test";
import { plannerPins, relaxablePins } from "../src/pins";

test("a host pin the task was created with is never relaxed", () => {
  const req = "os:macos,host:huacnlee-macbook";
  expect(plannerPins("host:huacnlee-macbook", req)).toEqual([]);
  expect(relaxablePins({ requires: req })).toEqual([]);
});

test("a host pin the planner added may move while its machine is offline", () => {
  const soft = plannerPins("", "host:huacnlee-macbook");
  expect(soft).toEqual(["host:huacnlee-macbook"]);
  expect(relaxablePins({ requires: "host:huacnlee-macbook", soft_pins: soft.join(",") })).toEqual(["host:huacnlee-macbook"]);
});

test("mixed pins: only the planner's pick is relaxable", () => {
  const req = "host:jason-macmini-lb,host:huacnlee-macbook";
  const soft = plannerPins("host:huacnlee-macbook", req).join(",");
  expect(relaxablePins({ requires: req, soft_pins: soft })).toEqual(["host:jason-macmini-lb"]);
});
