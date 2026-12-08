// Tests for estimateAnalysisService.js's response handling — the part of
// the AI call that's actually fragile: parsing whatever text the model
// sends back into the structured findings shape the rest of the app
// expects. Mocks @anthropic-ai/sdk directly (not the whole service module,
// unlike voice-note.test.js's approach for its sibling service) because
// this is the one place in the codebase that exercises that parsing logic
// at all.
import { describe, it, expect, vi, beforeEach } from "vitest";

const createMock = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      this.messages = { create: createMock };
    }
  },
}));

function textResponse(text, overrides = {}) {
  return {
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 100, output_tokens: 50 },
    ...overrides,
  };
}

const baseArgs = {
  projectInfo: { "Project type": "Roof replacement" },
  estimateText: "Shingle roof, tear-off and replace.",
  documentFiles: [],
  vaultItems: [{ id: "item-1", title: "Drip edge", category: "roofing" }],
};

beforeEach(() => {
  createMock.mockReset();
  process.env.ANTHROPIC_API_KEY = "fake-key";
});

describe("analyzeEstimate", () => {
  it("parses a clean JSON response into findings", async () => {
    const { analyzeEstimate } = await import("../estimateAnalysisService.js");
    createMock.mockResolvedValueOnce(
      textResponse(
        JSON.stringify({
          findings: [
            {
              item_id: "item-1",
              title: "Drip edge",
              scope_status: "not_found_in_estimate",
              reason: "Not mentioned in the estimate text.",
              confidence: "medium",
            },
          ],
        }),
      ),
    );

    const result = await analyzeEstimate(baseArgs);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].item_id).toBe("item-1");
    expect(result.findings[0].requires_human_verification).toBe(true);
  });

  it("strips a markdown code fence before parsing", async () => {
    const { analyzeEstimate } = await import("../estimateAnalysisService.js");
    createMock.mockResolvedValueOnce(textResponse('```json\n{"findings": []}\n```'));
    const result = await analyzeEstimate(baseArgs);
    expect(result.findings).toEqual([]);
  });

  it("recovers JSON surrounded by stray prose the model wasn't supposed to add", async () => {
    const { analyzeEstimate } = await import("../estimateAnalysisService.js");
    createMock.mockResolvedValueOnce(
      textResponse('Here is the analysis:\n{"findings": []}\nLet me know if you need anything else!'),
    );
    const result = await analyzeEstimate(baseArgs);
    expect(result.findings).toEqual([]);
  });

  it("throws a specific, diagnosable error when the response was cut off by the token ceiling", async () => {
    const { analyzeEstimate } = await import("../estimateAnalysisService.js");
    // Deliberately truncated mid-object — this is what a real max_tokens
    // cutoff looks like, and must not fall through to the generic
    // "invalid JSON" message below.
    createMock.mockResolvedValueOnce(
      textResponse('{"findings": [{"item_id": "item-1", "title": "Drip edge"', { stop_reason: "max_tokens" }),
    );
    await expect(analyzeEstimate(baseArgs)).rejects.toThrow(/ran out of output space/);
  });

  it("throws the generic invalid-JSON error for genuinely unparseable text", async () => {
    const { analyzeEstimate } = await import("../estimateAnalysisService.js");
    createMock.mockResolvedValueOnce(textResponse("I'm not able to produce JSON for this request."));
    await expect(analyzeEstimate(baseArgs)).rejects.toThrow("Analysis model returned invalid JSON");
  });

  it("drops a finding referencing an item_id outside the knowledge base list rather than passing it through", async () => {
    const { analyzeEstimate } = await import("../estimateAnalysisService.js");
    createMock.mockResolvedValueOnce(
      textResponse(
        JSON.stringify({
          findings: [
            {
              item_id: "not-a-real-id",
              title: "Fabricated item",
              scope_status: "not_found_in_estimate",
              reason: "Made up.",
            },
          ],
        }),
      ),
    );
    const result = await analyzeEstimate(baseArgs);
    expect(result.findings[0].item_id).toBeNull();
  });
});
