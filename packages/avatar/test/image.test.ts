import assert from "node:assert/strict";
import { test } from "node:test";

import { imageHeader } from "../src/image.ts";

const samples = {
  png: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP8zwAFTDAGAwATKQED8NgHhAAAAABJRU5ErkJggg==",
  gif: "R0lGODdhAwACAIEAAP8AAAAAAAAAAAAAACwAAAAAAwACAAAIBgABCBwYEAA7",
  jpeg: "/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  webp: "UklGRhwAAABXRUJQVlA4TA8AAAAvAkAAAAcQ/Y/+ByKi/wEA",
};

for (const [format, data] of Object.entries(samples)) {
  test(`read the ${format} dimensions only when the header fits and neither side exceeds the limit`, () => {
    const bytes = Buffer.from(data, "base64");
    assert.deepEqual(imageHeader(bytes, 3), { mime: "image/" + format, width: 3, height: 2 });
    assert.equal(imageHeader(bytes, 2), undefined);
    const cut = { png: 23, gif: 9, jpeg: 97, webp: 24 }[format]!;
    assert.equal(imageHeader(bytes.subarray(0, cut), 3), undefined);
  });
}
