import { JobsPlatformConfig } from "../src/custom/platform-config.js";

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

test("platform capabilities require a real host boundary and retain old platform scope", () => {
  for (const [host, id] of [
    ["fixture.myworkdayjobs.com", "workday"],
    ["fixture.myworkdaysite.com", "workday"],
    ["careers.icims.com", "icims"],
    ["company.applytojob.com", "jazzhr"],
    ["company.theresumator.com", "jazzhr"],
    ["job-boards.eu.greenhouse.io", "greenhouse"],
    ["jobs.ashbyhq.com", "ashby"],
    ["company.breezy.hr", "breezy"],
    ["jobs.eu.lever.co", "lever"],
    ["www.tesla.com", "tesla"],
    ["jobs.ashbyhq.com.attacker.invalid", "generic"],
    ["fakegreenhouse.io", "generic"],
    ["myworkdayjobs.com.attacker.invalid", "generic"],
    ["noticims.com", "generic"],
    ["company.lever.co", "generic"],
    ["breezy.hr", "generic"],
  ]) {
    const dom = new JSDOM("<form></form>", {
      url: "https://" + host,
    });
    try {
      const result = JobsPlatformConfig.detect(dom.window.document);
      assert.equal(result.id, id, host);
      assert(Object.isFrozen(result));
    } finally {
      dom.window.close();
    }
  }
});
