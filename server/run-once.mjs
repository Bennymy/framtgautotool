import { FarmtgClient } from "./farmtg-client.mjs";

const token = process.env.FARMTG_JWT;
const cropId = process.env.FARMTG_CROP_ID || "69f85a3a2c24a6892a6110bf";

if (!token) {
  console.error("Missing FARMTG_JWT. Provide a server-issued FarmTG JWT.");
  process.exit(1);
}

const client = new FarmtgClient({ token });

try {
  await client.connect();
  await client.waitForPlots();

  const maturePlots = client.getMaturePlots();
  if (maturePlots.length > 0) {
    const beforeHarvestVersion = client.plotsVersion;
    const result = await client.harvestAll();
    console.log(
      JSON.stringify(
        {
          action: "harvest_all",
          harvested_count: result.data?.harvested_count ?? 0,
          failed_count: result.data?.failed_count ?? 0,
        },
        null,
        2,
      ),
    );

    await client.waitForPlots({ afterVersion: beforeHarvestVersion, timeoutMs: 5_000 }).catch(() => {});
  }

  const inventory = await client.refreshInventory();
  const seed = inventory.find((item) => item.crop_id === cropId);
  const emptyPlots = client.getEmptyPlots();
  const plantableCount = Math.min(seed?.count ?? 0, emptyPlots.length);

  for (const plotIndex of emptyPlots.slice(0, plantableCount)) {
    const result = await client.plant(plotIndex, cropId);
    console.log(
      JSON.stringify(
        {
          action: "plant",
          plot_index: plotIndex,
          ok: result.ok,
          crop_name: result.data?.data?.crop_name,
          mature_seconds: result.data?.data?.mature_seconds,
        },
        null,
        2,
      ),
    );
  }

  if (maturePlots.length === 0 && plantableCount === 0) {
    console.log(JSON.stringify({ action: "noop", reason: "no mature or empty plots" }, null, 2));
  }
} finally {
  client.close();
}
