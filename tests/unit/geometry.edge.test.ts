import { describe, it, expect } from "vitest";
import type { InkElement, Point, Rect } from "../../shared/types";
import {
  distPointToSegment, inkAbsolutePoints, inkBBox, pointInPolygon, polylineLength,
  rectCenter, rectContainsPoint, rectExpand, rectGap, rectIntersects, rectUnion,
  segmentIntersectsRect, segmentsIntersect,
} from "../../shared/geometry";

const p = (x: number, y: number): Point => ({ x, y });
const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const ink = (type: InkElement["type"], overrides: Partial<InkElement> = {}): InkElement =>
  ({ id: type, type, x: 10, y: 20, width: 40, height: 20, ...overrides });

describe("rectangle geometry at boundaries", () => {
  it.each([
    ["two points", r(0, 0, 0, 0), r(5, 6, 0, 0), r(0, 0, 5, 6)],
    ["contained rectangle", r(-10, -10, 40, 40), r(0, 0, 2, 2), r(-10, -10, 40, 40)],
    ["negative coordinates", r(-20, -5, 10, 10), r(-5, -20, 10, 10), r(-20, -20, 25, 25)],
    ["touching edges", r(0, 0, 10, 10), r(10, 2, 5, 5), r(0, 0, 15, 10)],
  ])("rectUnion handles %s", (_name, a, b, wanted) => expect(rectUnion(a, b)).toEqual(wanted));

  it.each([
    ["positive padding", r(0, 0, 10, 20), 3, r(-3, -3, 16, 26)],
    ["zero-size point", r(-4, 5, 0, 0), 2, r(-6, 3, 4, 4)],
    ["negative padding", r(0, 0, 10, 20), -2, r(2, 2, 6, 16)],
  ])("rectExpand handles %s", (_name, box, pad, wanted) => expect(rectExpand(box, pad)).toEqual(wanted));

  it.each([
    ["top-left vertex", r(-3, -4, 10, 10), p(-3, -4), true],
    ["bottom-right vertex", r(-3, -4, 10, 10), p(7, 6), true],
    ["zero-size point", r(2, 3, 0, 0), p(2, 3), true],
    ["just outside", r(-3, -4, 10, 10), p(7.001, 6), false],
  ])("rectContainsPoint handles %s", (_name, box, point, wanted) => expect(rectContainsPoint(box, point)).toBe(wanted));

  it.each([
    ["negative origin", r(-10, -20, 4, 8), p(-8, -16)],
    ["zero size", r(3, 5, 0, 0), p(3, 5)],
  ])("rectCenter handles %s", (_name, box, wanted) => expect(rectCenter(box)).toEqual(wanted));

  it.each([
    ["horizontal edge contact", r(0, 0, 10, 10), r(10, 2, 5, 5), true],
    ["corner contact", r(0, 0, 10, 10), r(10, 10, 5, 5), true],
    ["containment", r(0, 0, 10, 10), r(2, 2, 1, 1), true],
    ["separated points", r(0, 0, 0, 0), r(1, 1, 0, 0), false],
  ])("rectIntersects handles %s", (_name, a, b, wanted) => expect(rectIntersects(a, b)).toBe(wanted));

  it.each([
    ["touching edges", r(0, 0, 10, 10), r(10, 2, 5, 5), 0],
    ["containment", r(0, 0, 10, 10), r(2, 2, 1, 1), 0],
    ["horizontal separation", r(-10, 0, 5, 5), r(0, 0, 5, 5), 5],
    ["diagonal separation", r(0, 0, 1, 1), r(4, 5, 1, 1), 5],
  ])("rectGap handles %s", (_name, a, b, wanted) => expect(rectGap(a, b)).toBe(wanted));
});

describe("pointInPolygon edge cases", () => {
  const square = [p(0, 0), p(10, 0), p(10, 10), p(0, 10)];
  it.each([[[]], [[p(0, 0)]], [[p(0, 0), p(10, 0)]]])("rejects a polygon with fewer than three vertices (%#)", poly => {
    expect(pointInPolygon(p(0, 0), poly)).toBe(false);
  });
  it("includes a vertex", () => expect(pointInPolygon(p(0, 0), square)).toBe(true));
  it("includes a horizontal edge", () => expect(pointInPolygon(p(5, 0), square)).toBe(true));
  it("includes a vertical edge", () => expect(pointInPolygon(p(10, 5), square)).toBe(true));
  it("gives the same answer in clockwise and counter-clockwise order", () => {
    for (const point of [p(5, 5), p(10, 5), p(11, 5)])
      expect(pointInPolygon(point, square)).toBe(pointInPolygon(point, [...square].reverse()));
  });
  it("ignores duplicate consecutive vertices", () => {
    expect(pointInPolygon(p(5, 5), [square[0], square[1], square[1], square[2], square[3]])).toBe(true);
  });
  it("excludes the notch of a concave polygon", () => {
    const concave = [p(0, 0), p(8, 0), p(8, 8), p(5, 8), p(5, 3), p(3, 3), p(3, 8), p(0, 8)];
    expect(pointInPolygon(p(1, 6), concave)).toBe(true);
    expect(pointInPolygon(p(4, 6), concave)).toBe(false);
  });
  it("uses even-odd filling for a self-intersecting bow-tie", () => {
    const bowTie = [p(0, 0), p(8, 8), p(0, 8), p(8, 0)];
    expect(pointInPolygon(p(4, 1), bowTie)).toBe(true);
    expect(pointInPolygon(p(4, 7), bowTie)).toBe(true);
    expect(pointInPolygon(p(-1, 4), bowTie)).toBe(false);
  });
});

describe("segment and polyline edge cases", () => {
  it.each([
    ["collinear overlap", p(0, 0), p(10, 0), p(5, 0), p(15, 0), true],
    ["collinear disjoint", p(0, 0), p(4, 0), p(5, 0), p(10, 0), false],
    ["endpoint contact", p(0, 0), p(5, 5), p(5, 5), p(9, 1), true],
    ["parallel separated", p(0, 0), p(5, 0), p(0, 1), p(5, 1), false],
    ["two coincident points", p(2, 2), p(2, 2), p(2, 2), p(2, 2), true],
    ["point on segment", p(2, 0), p(2, 0), p(0, 0), p(5, 0), true],
    ["point off segment", p(2, 1), p(2, 1), p(0, 0), p(5, 0), false],
  ] as const)("segmentsIntersect handles %s", (_name, a, b, c, d, wanted) => expect(segmentsIntersect(a, b, c, d)).toBe(wanted));

  const box = r(0, 0, 10, 10);
  it.each([
    ["fully inside", p(2, 2), p(8, 8), true],
    ["exact corner contact", p(-5, -5), p(0, 0), true],
    ["along an edge", p(-5, 0), p(15, 0), true],
    ["zero length inside", p(5, 5), p(5, 5), true],
    ["zero length outside", p(-1, -1), p(-1, -1), false],
  ] as const)("segmentIntersectsRect handles %s", (_name, a, b, wanted) => expect(segmentIntersectsRect(a, b, box)).toBe(wanted));

  it.each([
    ["zero-length segment", p(3, 4), p(0, 0), p(0, 0), 5],
    ["projection before start", p(-3, 4), p(0, 0), p(10, 0), 5],
    ["projection after end", p(13, 4), p(0, 0), p(10, 0), 5],
  ] as const)("distPointToSegment handles %s", (_name, point, a, b, wanted) => expect(distPointToSegment(point, a, b)).toBe(wanted));

  it.each([
    ["empty", [], 0],
    ["one point", [p(2, 3)], 0],
    ["repeated points", [p(0, 0), p(0, 0), p(3, 4), p(3, 4)], 5],
  ] as const)("polylineLength handles %s", (_name, points, wanted) => expect(polylineLength([...points])).toBe(wanted));
});

describe("Excalidraw ink coordinate edge cases", () => {
  it.each(["freedraw", "line", "arrow"] as const)("offsets %s relative points", type => {
    expect(inkAbsolutePoints(ink(type, { points: [p(-5, 2), p(3, -4)] }))).toEqual([p(5, 22), p(13, 16)]);
  });
  it.each(["freedraw", "line", "arrow"] as const)("handles %s without points", type => {
    const el = ink(type);
    expect(inkAbsolutePoints(el)).toEqual([]);
    expect(inkBBox(el)).toEqual(r(10, 20, 0, 0));
  });
  it("returns rectangle corners in order", () => {
    expect(inkAbsolutePoints(ink("rectangle"))).toEqual([p(10, 20), p(50, 20), p(50, 40), p(10, 40)]);
  });
  it("returns diamond vertices in order", () => {
    expect(inkAbsolutePoints(ink("diamond"))).toEqual([p(30, 20), p(50, 30), p(30, 40), p(10, 30)]);
  });
  it("samples the ellipse and retains its full bounding box", () => {
    const el = ink("ellipse");
    expect(inkAbsolutePoints(el)).toHaveLength(24);
    expect(inkAbsolutePoints(el)[0]).toEqual(p(50, 30));
    expect(inkBBox(el).x).toBeCloseTo(10);
    expect(inkBBox(el).y).toBeCloseTo(20);
    expect(inkBBox(el).w).toBeCloseTo(40);
    expect(inkBBox(el).h).toBeCloseTo(20);
  });
  it("uses the text element's declared box", () => {
    expect(inkBBox(ink("text", { text: "multi\nline", width: 60, height: 32 }))).toEqual(r(10, 20, 60, 32));
  });
  it("normalizes a rectangle with negative width and height", () => {
    expect(inkBBox(ink("rectangle", { width: -40, height: -20 }))).toEqual(r(-30, 0, 40, 20));
  });
  it("normalizes an ellipse with negative width and height", () => {
    const box = inkBBox(ink("ellipse", { width: -40, height: -20 }));
    expect(box.x).toBeCloseTo(-30);
    expect(box.y).toBeCloseTo(0);
    expect(box.w).toBeCloseTo(40);
    expect(box.h).toBeCloseTo(20);
  });
  it("normalizes a diamond with negative width and height", () => {
    expect(inkBBox(ink("diamond", { width: -40, height: -20 }))).toEqual(r(-30, 0, 40, 20));
  });
  it("normalizes a text box with negative width and height", () => {
    expect(inkBBox(ink("text", { width: -40, height: -20 }))).toEqual(r(-30, 0, 40, 20));
  });
});
