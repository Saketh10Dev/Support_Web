
require("dotenv").config();

async function testHindsight() {
  try {
    const { HindsightClient } = await import(
      "@vectorize-io/hindsight-client"
    );

    const client = new HindsightClient({
      baseUrl: process.env.HINDSIGHT_BASE_URL,
      apiKey: process.env.HINDSIGHT_API_KEY
    });

    const bankId = process.env.HINDSIGHT_BANK_ID;

    if (!bankId || !process.env.HINDSIGHT_API_KEY) {
      throw new Error("Missing Hindsight credentials in .env");
    }

    console.log("Testing Hindsight connection...");

    await client.retain(
      bankId,
      "Orbitdesk test: Customer Alex Morgan prefers email support."
    );

    console.log("Memory stored successfully!");

    const result = await client.recall(
      bankId,
      "How does Alex Morgan prefer to receive support?"
    );

    console.log("Recalled memories:");

    result.results.forEach((memory) => {
      console.log("-", memory.text);
    });

    console.log("HINDSIGHT CONNECTION SUCCESSFUL!");
  } catch (error) {
    console.error("Hindsight test failed:", error.message);
  }
}

testHindsight();
