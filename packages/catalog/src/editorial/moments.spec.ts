import { canBeMoment, readMoment, toPicked } from "./moments";

describe("a day", () => {
  test("is one once it is whole and in the calendar", () => {
    expect(readMoment("2027-01-31", "day")).toBe("2027-01-31");
    expect(readMoment(" 2027-01-31 ", "day")).toBe("2027-01-31");
    ["2027-01-3", "2027-02-30", "2027-13-01", "31/01/2027", "", "2027-01-31T10:00Z"].forEach(
      (typed) => expect(readMoment(typed, "day")).toBeUndefined(),
    );
  });
});

describe("a moment", () => {
  test("stays as it is written", () => {
    ["2027-01-31T10:00:00Z", "2027-01-31T10:00:00.500Z", "2027-01-31T10:00:00+02:00"].forEach(
      (typed) => expect(readMoment(typed, "time")).toBe(typed),
    );
  });

  test("needs no seconds or zone to be typed", () => {
    expect(readMoment("2027-01-31 10:00", "time")).toBe("2027-01-31T10:00:00Z");
    expect(readMoment("2027-01-31t10:00z", "time")).toBe("2027-01-31T10:00:00Z");
    ["2027-01-31", "2027-01-31T10", "2027-01-31T25:00", "2027-02-30T10:00"].forEach((typed) =>
      expect(readMoment(typed, "time")).toBeUndefined(),
    );
  });

  test("may be a day alone where either will do", () => {
    expect(readMoment("2027-01-31", "either")).toBe("2027-01-31");
    expect(readMoment("2027-01-31 10:00", "either")).toBe("2027-01-31T10:00:00Z");
  });

  test("is picked by its hours in UTC", () => {
    expect(toPicked("2027-01-31T10:00:00+02:00", "time")).toBe("2027-01-31T08:00");
    expect(toPicked("2027-01-31", "day")).toBe("2027-01-31");
    expect(toPicked("soon", "day")).toBe("");
  });
});

describe("what is on its way", () => {
  /** Every beginning of a text */
  const typing = (text: string) => [...text].map((_, index) => text.slice(0, index + 1));

  test("is not wrong at any letter of it", () => {
    ["2027-01-31", "2028-02-29", "2027-11-30", "2027-10-05"].forEach((day) =>
      typing(day).forEach((typed) =>
        expect([typed, canBeMoment(typed, "day")]).toEqual([typed, true]),
      ),
    );
    ["2027-01-31T23:59:59Z", "2027-01-31T10:00:00+02:00"].forEach((moment) =>
      typing(moment).forEach((typed) =>
        expect([typed, canBeMoment(typed, "time")]).toEqual([typed, true]),
      ),
    );
  });

  test("is wrong once nothing makes it one", () => {
    ["soon", "31/", "2027-13", "2027-02-3", "2027-01-311"].forEach((typed) =>
      expect(canBeMoment(typed, "day")).toBe(false),
    );
    ["2027-01-31T3", "2027-01-31T10:7"].forEach((typed) =>
      expect(canBeMoment(typed, "time")).toBe(false),
    );
  });
});
