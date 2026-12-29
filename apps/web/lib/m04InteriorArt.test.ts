import test from "node:test";
import assert from "node:assert/strict";
import { m04InteriorImage } from "../components/event-studio/m04InteriorArt";

const base = "/event-studio/interiors/";

test("maps each event format to its approved warm interior art", () => {
  for (const format of ["private", "wedding", "corporate", "birthday", "concert", "other"]) {
    assert.equal(m04InteriorImage("format", format), `${base}format-${format}.webp`);
  }
});

test("maps the shared draft steps to local interior art", () => {
  assert.equal(m04InteriorImage("date", "any"), `${base}date-city.webp`);
  assert.equal(m04InteriorImage("guests", "80"), `${base}guests.webp`);
  assert.equal(m04InteriorImage("budget", "100000"), `${base}budget.webp`);
});

test("maps rider choices without inventing rider values", () => {
  const choices = new Map([
    ["Звук", "sound"], ["Свет", "light"], ["Сцена", "stage"],
    ["Гримёрка", "green-room"], ["Техника", "equipment"], ["Трансфер", "transfer"],
  ]);
  for (const [label, slug] of choices) assert.equal(m04InteriorImage("rider", label), `${base}rider-${slug}.webp`);
});

test("uses real supplier photos first and decorative fallback only when absent", () => {
  assert.equal(m04InteriorImage("artist", "performer-1", "https://cdn.example/real-artist.webp"), "https://cdn.example/real-artist.webp");
  assert.equal(m04InteriorImage("venue", "venue-1", "https://cdn.example/real-venue.webp"), "https://cdn.example/real-venue.webp");
  assert.equal(m04InteriorImage("artist", "performer-1"), `${base}artist-placeholder.webp`);
  assert.equal(m04InteriorImage("artist", "performer-1", " \t"), `${base}artist-placeholder.webp`);
  assert.equal(m04InteriorImage("venue", "venue-1", " https://cdn.example/real-venue.webp "), "https://cdn.example/real-venue.webp");
  assert.equal(m04InteriorImage("venue", "venue-1", "  "), `${base}venue-placeholder.webp`);
});

test("does not assign generated art to empty/deferred catalogue states", () => {
  assert.equal(m04InteriorImage("artist", "defer", null, "defer"), undefined);
  assert.equal(m04InteriorImage("venue", "empty", null, "empty"), undefined);
  assert.equal(m04InteriorImage("artist", "skeleton", null, "skeleton"), undefined);
});
