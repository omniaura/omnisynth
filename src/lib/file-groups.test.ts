import { test } from "node:test";
import assert from "node:assert/strict";
import { fileGroups } from "./file-groups";
test("same-title copies keep separate links, formats, and private saves", () => {
  const project = { title: "Night Relay", format: "project", id:"a" };
  const files = [{...project, shareId:"one"}, {...project, id:"b", format:"loop"},
    {...project,id:"c",shareId:"two"}, {...project,id:"d"}];
  assert.deepEqual(fileGroups(files), [[files[0],files[2],files[3]], [files[1]]]);
  assert.deepEqual(fileGroups([]), []);
});
