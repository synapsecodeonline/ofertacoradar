import { describe, expect, it } from "vitest";
import { isBot } from "./bots";

describe("isBot", () => {
  it("filtra bots/crawlers comuns", () => {
    expect(isBot("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
    expect(isBot("facebookexternalhit/1.1")).toBe(true);
    expect(isBot("curl/8.0")).toBe(true);
    expect(isBot("HeadlessChrome/120")).toBe(true);
    expect(isBot(null)).toBe(false);
    expect(isBot(undefined)).toBe(false);
  });

  it("filtra preview de link do WhatsApp (UA puro, sem browser)", () => {
    expect(isBot("WhatsApp/2.23.20.0 A")).toBe(true);
    expect(isBot("WhatsApp/2.21.1.15")).toBe(true);
  });

  it("NAO filtra navegador interno do WhatsApp (visitante real)", () => {
    const androidWebView =
      "Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Version/4.0 Chrome/118.0.0.0 Mobile " +
      "Safari/537.36 WhatsApp/2.23.20.0";
    expect(isBot(androidWebView)).toBe(false);
  });

  it("filtra TelegramBot de preview mas nao navegador real", () => {
    expect(isBot("TelegramBot (like TwitterBot)")).toBe(true);
    const telegramWebView =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
      "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 " +
      "Telegram";
    expect(isBot(telegramWebView)).toBe(false);
  });

  it("filtra UA sintetico de scraper (Android 10; K)", () => {
    expect(
      isBot(
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36",
      ),
    ).toBe(true);
  });

  it("nao filtra browsers normais", () => {
    expect(
      isBot(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) " +
          "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 " +
          "Mobile/15E148 Safari/604.1",
      ),
    ).toBe(false);
    expect(
      isBot(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      ),
    ).toBe(false);
  });
});
