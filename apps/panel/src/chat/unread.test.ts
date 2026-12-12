import { expect, it } from "vitest";
import { badgeCount, mergeReadState, parseReadState } from "./unread.js";

it("ignores damaged or unsupported browser state", () => {
  for (const value of [
    null,
    "broken",
    "{}",
    '{"since":-1,"read":[]}',
    '{"since":1,"read":[42]}',
  ])
    expect(parseReadState(value)).toBeUndefined();
  expect(parseReadState('{"since":100,"read":["reply"]}')).toEqual({
    since: 100,
    read: ["reply"],
  });
});

it("merges concurrent tab reads without losing either receipt or the earlier baseline", () => {
  const a = { since: 100, read: ["newer-task"] };
  const b = { since: 101, read: ["older-task"] };
  expect(mergeReadState(a, b)).toEqual(mergeReadState(b, a));
  expect(mergeReadState(a, b)).toEqual({
    since: 100,
    read: ["newer-task", "older-task"],
  });
  expect(mergeReadState(a, a)).toEqual(a);
});

it("caps visual badges without capping actual unread counts", () => {
  expect(badgeCount(3)).toBe("3");
  expect(badgeCount(99)).toBe("99");
  expect(badgeCount(100)).toBe("99+");
});
