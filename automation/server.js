import express from "express";
import cors from "cors";
import { runPlaywrightFallback } from "./playwrightRunner.js";

const app = express();
app.use(cors());
app.use(express.json());

app.post("/run", async (req, res) => {
  try {
    const job = req.body;
    console.log("Received escalation job:", job);

    const result = await runPlaywrightFallback(job);

    res.json({
      ...result,
      source: "PLAYWRIGHT_RUNNER"
    });

  } catch (err) {
    console.error("Runner crash:", err);
    res.status(500).json({
      outcome: "STILL_BLOCKED",
      mode: "PLAYWRIGHT",
      error: "Runner error"
    });
  }
});

const PORT = 5050;
app.listen(PORT, () =>
  console.log(`AutoSupply runner listening on http://localhost:${PORT}`)
);
