import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { DateBadge } from "../DateBadge";

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  ["zh-CN", "星期三"],
  ["zh-TW", "星期三"],
  ["ja", "水曜日"],
  ["ko", "수요일"],
  ["en", "Wednesday"],
])("renders task weekdays in %s even when the system uses another language", async (language, weekday) => {
  await i18n.changeLanguage(language);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 14, 12));
  expect(renderToStaticMarkup(<DateBadge dateStr="2026-12-16" />)).toContain(weekday);
});
