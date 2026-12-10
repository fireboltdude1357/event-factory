// Drives the running game through its real UI and writes screenshots,
// recordings and results.json to --out. Exit 1 when any step fails.
//
//   node .agents/skills/verify/scripts/drive.mjs --url http://localhost:5391 --out .verify/runs/<id>/artifacts [--flow all|levels|build|retry|inspect|idle|phone|editor|endless|shelf]
//
// browser.mjs says which browser it drives. Run it from the repo root: the
// editor flow runs `pnpm pack:check` on the level it exports, and the shelf
// flow counts the packs in packs/. `all` runs every flow but shelf, against a
// server started with EVENT_FACTORY_PACK. `shelf` needs a server without it.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    out: { type: "string" },
    flow: { type: "string", default: "all" },
  },
})
if (!args.url || !args.out) throw new Error("--url and --out are required")
const flows = { levels: levelsFlow, build: buildFlow, retry: retryFlow, inspect: inspectFlow, idle: idleFlow, phone: phoneFlow, editor: editorFlow, endless: endlessFlow, shelf: shelfFlow }
// `all` means one pack's flows. The shelf needs a server with no EVENT_FACTORY_PACK, so it runs only when named.
const inAll = (name) => name !== "shelf"
if (args.flow !== "all" && !Object.hasOwn(flows, args.flow))
  throw new Error(`unknown --flow ${args.flow}; expected all|${Object.keys(flows).join("|")}`)
mkdirSync(args.out, { recursive: true })
const { browser } = await import("./browser.mjs")

const desktop = { width: 1280, height: 800 }
const phone = { width: 390, height: 844 }
const errors = []
const results = []
// Only the contexts this drive opened are closed at the end: a shared browser may hold someone else's.
const opened = []
let current = null
const record = (step, ok, detail) => {
  results.push({ step, ok, detail })
  console.log(`${ok ? "pass" : "FAIL"} ${step}: ${detail}`)
}

// Each context starts with empty storage, so progress from one flow never leaks into another.
async function open(viewport, name) {
  const context = await browser.newContext({
    viewport,
    hasTouch: viewport === phone,
    deviceScaleFactor: viewport === phone ? 2 : 1,
    recordVideo: { dir: join(args.out, "video", name), size: viewport },
  })
  opened.push(context)
  const page = await context.newPage()
  current = { page, name }
  page.on("pageerror", (e) => errors.push(`${name}: ${e}`))
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`))
  return { context, page, shot: (file) => page.screenshot({ path: join(args.out, `${file}.png`) }) }
}

const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" })
const appears = (locator) => locator.waitFor({ timeout: 2000 }).then(() => true, () => false)
const levelLinks = (page) => page.locator("a[data-level]")

async function openLevel(page, index) {
  await page.goto(args.url)
  await levelLinks(page).nth(index).click()
  await page.locator("canvas[data-cell]").waitFor()
  await page.evaluate(() => document.fonts.ready)
}

// Waits for the outcome heading. The game halts the clock when a level finishes.
async function outcome(page) {
  const heading = page.getByRole("heading", { name: /^Level (complete|lost)/ })
  await heading.waitFor({ timeout: 90_000 })
  return heading.innerText()
}

// The map canvas publishes its cell size and origin, so a cell is a click position.
async function cellCenter(page, x, y) {
  const canvas = page.locator("canvas[data-cell]")
  const box = await canvas.boundingBox()
  const { cell, ox, oy } = await canvas.evaluate((el) => ({ cell: Number(el.dataset.cell), ox: Number(el.dataset.ox), oy: Number(el.dataset.oy) }))
  return { x: box.x + ox + (x + 0.5) * cell, y: box.y + oy + (y + 0.5) * cell }
}

async function drag(page, from, to) {
  const a = await cellCenter(page, ...from)
  const b = await cellCenter(page, ...to)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 10 })
  await page.mouse.up()
}

const tool = (page, title) => page.getByRole("button", { name: new RegExp(title) }).first()
const paints = (page) => page.locator("canvas[data-cell]").evaluate((el) => Number(el.dataset.paints))
const completeCount = async (page) => {
  await page.goto(args.url)
  await levelLinks(page).first().waitFor()
  return page.getByText(/of \d+ levels complete/).innerText()
}

async function levelsFlow() {
  const { context, page, shot } = await open(desktop, "levels")
  await page.goto(args.url)
  await levelLinks(page).first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  const count = await levelLinks(page).count()
  record("level-select", count > 0, `${count} levels listed`)
  await shot("levels")
  await page.goto(new URL("#%E0", args.url).href)
  const listed = await levelLinks(page).count()
  record("malformed-hash", listed === count, `${listed} levels listed for #%E0`)
  for (let i = 0; i < count; i++) {
    await openLevel(page, i)
    const title = await page.locator("h1").first().innerText()
    await button(page, "Show solution").click()
    if (i === count - 1) {
      // One level at normal speed, so the recording and a mid-run screenshot show the factory running.
      await button(page, "Play").click()
      await page.waitForTimeout(7000)
      await shot(`level-${i + 1}-running`)
    } else await button(page, "Play").click()
    await button(page, "8×").click()
    const text = await outcome(page)
    await page.waitForTimeout(500)
    await shot(`level-${i + 1}-ending`)
    await page.waitForTimeout(1500)
    await shot(`level-${i + 1}-solution`)
    record(`solution-wins:${title}`, text.startsWith("Level complete"), text)
  }
  const progress = await completeCount(page)
  record("solution-is-not-progress", progress.startsWith("0 of"), `after watching every reference solution the list says "${progress}"`)
  await context.close()
}

// Builds the first example level by hand: belts by drag, a service by click.
async function buildFlow() {
  const { context, page, shot } = await open(desktop, "build")
  await openLevel(page, 0)
  await shot("level-1-start")
  await tool(page, "Kafka partition").click()
  await drag(page, [2, 1], [4, 1])
  await tool(page, "PaymentService").click()
  const service = await cellCenter(page, 5, 1)
  await page.mouse.move(service.x, service.y)
  await shot("build-ghost")
  await page.mouse.click(service.x, service.y)
  await page.keyboard.press("1")
  await drag(page, [6, 1], [9, 1])
  await page.keyboard.press("Escape")
  await shot("build-placed")
  await button(page, "Play").click()
  await page.waitForTimeout(4000)
  await shot("build-running")
  await button(page, "8×").click()
  const text = await outcome(page)
  await page.waitForTimeout(2000)
  await shot("build-finished")
  record("hand-built-layout-wins", text.startsWith("Level complete"), text)
  const next = await button(page, /^Next level/).count()
  record("win-offers-next-level", next > 0, next > 0 ? "the result card offers the next level" : "no Next level button")
  const progress = await completeCount(page)
  await page.reload()
  await levelLinks(page).first().waitFor()
  const kept = await page.getByText(/of \d+ levels complete/).innerText()
  await shot("levels-progress")
  record("win-is-recorded", progress.startsWith("1 of") && kept === progress, `list says "${progress}", and "${kept}" after a reload`)
  await context.close()
}

// Loses the first level with a line that skips the service, then fixes that same layout and wins.
async function retryFlow() {
  const { context, page, shot } = await open(desktop, "retry")
  await openLevel(page, 0)
  await tool(page, "Kafka partition").click()
  await drag(page, [2, 1], [9, 1])
  await page.keyboard.press("Escape")
  await button(page, "8×").click()
  await button(page, "Play").click()
  const lost = await outcome(page)
  await page.waitForTimeout(1200)
  await shot("retry-lost")
  record("wrong-layout-loses", lost.startsWith("Level lost"), lost)
  await button(page, "Fix and retry").click()
  // The belts are still there: dropping the service onto the line is all the fix needs.
  await tool(page, "PaymentService").click()
  const service = await cellCenter(page, 5, 1)
  await page.mouse.click(service.x, service.y)
  await page.keyboard.press("Escape")
  await shot("retry-fixed")
  await button(page, "Play").click()
  const won = await outcome(page)
  await page.waitForTimeout(1200)
  await shot("retry-won")
  record("retry-keeps-layout", won.startsWith("Level complete"), `after Fix and retry and one new building: ${won}`)
  await context.close()
}

// Pauses the payments level mid-run, steps it, and inspects a parcel and a building.
async function inspectFlow() {
  const { context, page, shot } = await open(desktop, "inspect")
  await openLevel(page, 3)
  await button(page, "Show solution").click()
  await page.keyboard.press(" ")
  const played = await appears(button(page, "Pause"))
  await page.waitForTimeout(5000)
  await shot("level-4-live")
  await page.keyboard.press(" ")
  const paused = await appears(button(page, "Play"))
  record("space-toggles-clock", played && paused, `focused Show solution, Space ${played ? "played" : "did not play"}, Space again ${paused ? "paused" : "did not pause"}`)
  // A keyboard user who tabbed to a control still activates it with Space.
  let tabbed = false
  for (let i = 0; i < 60 && !tabbed; i++) {
    await page.keyboard.press("Tab")
    tabbed = (await page.evaluate(() => document.activeElement?.textContent?.trim())) === "4×"
  }
  await page.keyboard.press(" ")
  const fourPressed = (await button(page, "4×").getAttribute("aria-pressed")) === "true"
  const stillPaused = (await button(page, "Play").count()) > 0
  record("space-activates-tabbed-control", tabbed && fourPressed && stillPaused, `tabbed to 4×: ${tabbed}, Space selected it: ${fourPressed}, clock stayed paused: ${stillPaused}`)
  await button(page, "1×").click()
  let found = false
  for (const x of [4, 3, 2, 6, 7, 8]) {
    const p = await cellCenter(page, x, 1)
    await page.mouse.click(p.x, p.y)
    if (await page.getByText("Idempotency key").count()) {
      found = true
      break
    }
  }
  await shot("inspect-event")
  record("inspect-event", found, found ? "event payload, key and correlation shown" : "no parcel found on the belt")

  const inspector = page.getByRole("tabpanel")
  const watched = await cellCenter(page, 4, 1)
  await page.mouse.click(watched.x, watched.y)
  let stale = 0
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press(".")
    const shown = await inspector.innerText()
    await page.mouse.click(watched.x, watched.y)
    if ((await inspector.innerText()) !== shown) stale++
  }
  record("inspect-follows-step", stale === 0, `${stale} of 20 steps left the inspector behind a fresh inspect`)
  const service = await cellCenter(page, 5, 1)
  await page.mouse.click(service.x, service.y)
  const doc = await page.getByText(/Charges the card/).count()
  await shot("inspect-building")
  record("inspect-building", doc > 0, doc > 0 ? "PaymentService doc from the pack shown" : "pack doc missing")
  await context.close()
}

// A running map repaints every frame. A paused one must stop once its last effect ends.
async function idleFlow() {
  const { context, page } = await open(desktop, "idle")
  // The first level, so this flow runs on a pack with only one.
  await openLevel(page, 0)
  // On the empty map the example pack's source waits for a belt, so ticks run with no effects. Only a map that paints
  // every frame while playing paints between ticks there. It paints on nearly every animation frame, also on a loaded
  // machine that runs a few frames a second. A map that paints only when the session changes paints 10 times a second
  // against 60 frames. Another pack's source may drop and flash, which keeps both painting and weakens this check.
  await button(page, "Play").click()
  await page.waitForTimeout(500)
  const played = await page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const cv = document.querySelector("canvas[data-cell]")
        const start = Number(cv.dataset.paints)
        const t0 = performance.now()
        let frames = 0
        requestAnimationFrame(function count(now) {
          if (now - t0 >= ms) return resolve({ frames, paints: Number(cv.dataset.paints) - start })
          frames++
          requestAnimationFrame(count)
        })
      }),
    3000,
  )
  await button(page, "Pause").click()
  record(
    "running-map-animates",
    played.frames >= 3 && played.paints >= 0.9 * played.frames,
    `${played.paints} paints in ${played.frames} animation frames over 3 s of play`,
  )

  // The solution run starts effects, which must end once paused.
  await button(page, "Show solution").click()
  await button(page, "Play").click()
  await page.waitForTimeout(1500)
  await button(page, "Pause").click()
  await page.mouse.move(5, 5)
  await page.waitForTimeout(2000)
  const c = await paints(page)
  await page.waitForTimeout(2000)
  const d = await paints(page)
  record("paused-map-is-still", d === c, `${d - c} paints in two seconds paused`)
  await context.close()
}

// The first level built and won at phone width with taps only.
async function phoneFlow() {
  const { context, page, shot } = await open(phone, "phone")
  await page.goto(args.url)
  await levelLinks(page).first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  await shot("phone-levels")
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  const listFits = await fits()
  await levelLinks(page).first().tap()
  await page.locator("canvas[data-cell]").waitFor()
  await page.waitForTimeout(400)
  await shot("phone-level-start")
  const tapCell = async (x, y) => {
    const p = await cellCenter(page, x, y)
    await page.touchscreen.tap(p.x, p.y)
  }
  await tool(page, "Kafka partition").tap()
  for (const x of [2, 3, 4, 6, 7, 8, 9]) await tapCell(x, 1)
  await tool(page, "PaymentService").tap()
  await tapCell(5, 1)
  await shot("phone-built")
  await button(page, "Play").tap()
  await page.waitForTimeout(3500)
  await shot("phone-running")
  await button(page, "8×").tap()
  const text = await outcome(page)
  await page.waitForTimeout(2000)
  await shot("phone-won")
  record("phone-tap-build-wins", text.startsWith("Level complete"), text)
  record("phone-no-sideways-scroll", listFits && (await fits()), `level list fits: ${listFits}, level screen fits: ${await fits()}`)

  // The endless run, by tap, when the pack has one.
  await page.goto(args.url)
  const link = page.locator("a[data-endless]").first()
  if (await link.count()) {
    await link.scrollIntoViewIfNeeded()
    await shot("phone-endless-card")
    await link.tap()
    await page.locator("canvas[data-cell]").waitFor()
    await button(page, "Show solution").tap()
    await button(page, "2×").tap()
    await button(page, "Play").tap()
    const spike = page.locator("[data-spike]")
    const hit = await spike.waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false)
    await page.waitForTimeout(800)
    const during = await spike.isVisible()
    await shot("phone-endless-spike")
    record("phone-endless-spike", hit && during, hit ? `HUD shows "${await spike.innerText()}", still shown 800 ms in: ${during}` : "no spike within 60 s at 2×")
    const run = await runEndless(page, (b) => b.tap())
    await page.waitForTimeout(1500)
    await shot("phone-endless-over")
    const label = await page.getByText("survived", { exact: true }).count()
    record("phone-endless-run", run.over && run.ticks > run.bar && label > 0, `run over: ${run.over}, HUD survived ${run.ticks} past the bar of ${run.bar}, label shown: ${label > 0}, screen fits: ${await fits()}`)
  }
  await context.close()
}

// The HUD's tick count and the level's maxTicks, which an endless run must pass to count as a win.
const hud = (page) => page.locator("[data-ticks]").evaluate((el) => ({ ticks: Number(el.textContent), bar: Number(el.dataset.bar) }))
const endlessOver = (page) => page.getByRole("heading", { name: "Endless run over" })

// Runs an endless run at 8× until it ends, or pauses it once it is far past the level's bar.
async function runEndless(page, press) {
  await press(button(page, "8×"))
  if (!(await button(page, "Pause").count())) await press(button(page, "Play"))
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline && !(await endlessOver(page).count())) {
    const { ticks, bar } = await hud(page)
    if (ticks >= bar * 3) {
      await press(button(page, "Pause"))
      break
    }
    await page.waitForTimeout(250)
  }
  return { ...(await hud(page)), over: (await endlessOver(page).count()) > 0 }
}

// The first endless level's run: open it from its card, watch a spike hit with the reference solution,
// run to the end, then build the reference by hand so the run counts as the player's.
async function endlessFlow() {
  const { context, page, shot } = await open(desktop, "endless")
  await page.goto(args.url)
  await levelLinks(page).first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  const link = page.locator("a[data-endless]").first()
  const offered = (await link.count()) > 0
  record("endless-card", offered, offered ? `the ${await link.getAttribute("data-endless")} card offers an endless run` : "no card offers an endless run")
  if (!offered) return context.close()
  await link.scrollIntoViewIfNeeded()
  await shot("endless-card")
  await link.click()
  await page.locator("canvas[data-cell]").waitFor()
  await page.evaluate(() => document.fonts.ready)
  const label = await page.getByText("survived", { exact: true }).count()
  const pressed = await button(page, "∞ Endless run").getAttribute("aria-pressed")
  record("endless-opens", label > 0 && pressed === "true" && page.url().endsWith("/endless"), `url ${page.url()}, HUD label survived: ${label > 0}, switch pressed: ${pressed}`)

  await button(page, "Show solution").click()
  await button(page, "2×").click()
  await button(page, "Play").click()
  const spike = page.locator("[data-spike]")
  const hit = await spike.waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false)
  // A second into the spike at 2×, so the belts have started to fill. The first spike lasts longer than that.
  await page.waitForTimeout(1000)
  const during = await spike.isVisible()
  await shot("endless-spike")
  record("endless-spike-shows", hit && during, hit ? `HUD shows "${await spike.innerText()}" at tick ${(await hud(page)).ticks}, still shown a second in: ${during}` : "no spike within 60 s at 2×")
  const assisted = await runEndless(page, (b) => b.click())
  await page.waitForTimeout(1500)
  await shot("endless-over")
  const survived = Number(await page.locator("[data-survived]").getAttribute("data-survived").catch(() => "NaN"))
  record(
    "endless-survives-past-bar",
    assisted.over && assisted.ticks > assisted.bar && survived === assisted.ticks,
    `run over: ${assisted.over}, HUD survived ${assisted.ticks} ticks past the bar of ${assisted.bar}, result card says ${survived}`,
  )

  // A hand-built copy of the reference: queue at (3,2) feeding PaymentServices at (5,0), (5,2) and (5,4), merging into the ledger.
  await button(page, "Clear").click()
  const place = async (title, cells) => {
    await tool(page, title).click()
    for (const [x, y] of cells) {
      const p = await cellCenter(page, x, y)
      await page.mouse.click(p.x, p.y)
    }
  }
  await place("Kafka partition", [[2, 2], [4, 2]])
  for (const [from, to] of [
    [[3, 1], [3, 0]], [[3, 0], [4, 0]], [[6, 0], [10, 0]], [[11, 0], [11, 1]],
    [[3, 3], [3, 4]], [[3, 4], [4, 4]], [[6, 4], [10, 4]], [[11, 4], [11, 3]],
    [[6, 2], [11, 2]],
  ])
    await drag(page, from, to)
  await place("orders queue", [[3, 2]])
  await place("PaymentService", [[5, 0], [5, 2], [5, 4]])
  await page.keyboard.press("Escape")
  await shot("endless-built")
  const own = await runEndless(page, (b) => b.click())
  await page.waitForTimeout(1500)
  await shot("endless-best")
  const best = await page.locator("[data-new-best]").isVisible()
  const complete = (await page.getByText(/counts as complete/).count()) > 0
  record("endless-best-run", own.over && best && complete, `own layout survived ${own.ticks} ticks; Best run badge: ${best}, level counts as complete: ${complete}`)

  // Back to the level: tick 0, the same layout, a fresh run.
  await button(page, "Back to the level").click()
  await page.getByText("tick", { exact: true }).waitFor()
  const left = await tool(page, "PaymentService").innerText()
  const restartOff = await button(page, "Restart").isDisabled()
  const back = await hud(page)
  await shot("endless-back")
  record("endless-back-keeps-layout", left.includes("×0") && restartOff && back.ticks === 0 && !page.url().endsWith("/endless"), `url ${page.url()}, tick ${back.ticks}, PaymentService tile "${left.replace(/\s+/g, " ")}", Restart disabled: ${restartOff}`)

  await page.goto(args.url)
  await levelLinks(page).first().waitFor()
  await page.reload()
  await levelLinks(page).first().waitFor()
  const card = await page.locator("a[data-endless]").first().innerText()
  const progress = await page.getByText(/of \d+ levels complete/).innerText()
  await page.locator("a[data-endless]").first().scrollIntoViewIfNeeded()
  await shot("endless-card-best")
  record("endless-best-kept", card.includes(`best run ${own.ticks} ticks`) && progress.startsWith("1 of"), `after a reload the card says "${card.replace(/\s+/g, " ")}" and the list "${progress}"`)
  await context.close()
}

// The editor, at both viewports: copy the last example level, move the ledger
// down a row, reroute the solution to it, prove it, play it and export it.
// Then the export goes into a scratch copy of the pack, which must pass pack:check.
async function editorFlow() {
  for (const viewport of [desktop, phone]) {
    const tag = viewport === phone ? "phone" : "desktop"
    const touch = viewport === phone
    const { context, page, shot } = await open(viewport, `editor-${tag}`)
    let steps = 0
    const act = async (fn) => {
      steps++
      await fn()
    }
    const press = (locator) => act(() => (touch ? locator.tap() : locator.click()))
    const paintCell = async (x, y) => {
      const p = await cellCenter(page, x, y)
      await act(() => (touch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y)))
    }
    const pickPiece = (title) => press(page.getByRole("group", { name: "Pieces" }).getByRole("button", { name: title, exact: true }))
    const face = async (facing) => {
      const rotate = page.getByRole("button", { name: /^Rotate, facing/ })
      for (let i = 0; i < 4 && (await rotate.getAttribute("aria-label")) !== `Rotate, facing ${facing}`; i++) await press(rotate)
    }

    await openLevel(page, 3)
    await press(button(page, "Edit a copy"))
    await page.getByRole("tablist", { name: "Layer" }).waitFor()
    await page.locator("canvas[data-cell]").waitFor()
    await page.waitForTimeout(400)
    await shot(`editor-${tag}-open`)
    const opened = page.url().endsWith("#/:edit/when-payments-fail")
    record(`editor-${tag}-opens-from-level`, opened, `Edit a copy opened ${page.url()}`)

    // The map: the ledger moves from (10, 1) to (10, 2).
    await press(page.getByRole("tab", { name: "Map" }))
    await pickPiece("Erase")
    await paintCell(10, 1)
    await pickPiece("General ledger")
    await face("east")
    await paintCell(10, 2)
    await shot(`editor-${tag}-map`)

    // The solution: the line turns down at column 9 and runs into the ledger.
    await press(page.getByRole("tab", { name: "Solution" }))
    await pickPiece("Kafka partition")
    await face("south")
    await paintCell(9, 1)
    await face("east")
    await paintCell(9, 2)
    await shot(`editor-${tag}-solution`)

    // An overlay cannot paint over the map, and a broken draft names its issue and cannot be checked.
    await paintCell(1, 1)
    const toast = await page.getByRole("status").filter({ hasText: "part of the map" }).count()
    record(`editor-${tag}-overlay-refuses-map-cell`, toast > 0, toast > 0 ? "painting a belt on the storefront's cell was refused with a toast" : "no toast")
    await press(page.getByRole("tab", { name: "Level" }))
    const id = page.getByLabel("Id", { exact: true })
    await act(() => id.fill("when-payments-fail"))
    const issues = page.getByRole("region", { name: "Issues" })
    const duplicate = issues.getByRole("listitem").filter({ hasText: 'duplicate scenario id "when-payments-fail"' })
    const issuePath = (await appears(duplicate)) ? await duplicate.locator("code").innerText() : "(no duplicate id issue)"
    const blocked = await button(page, "Check").isDisabled()
    await issues.scrollIntoViewIfNeeded()
    await shot(`editor-${tag}-issue`)
    record(`editor-${tag}-issue-at-path`, issuePath === "id" && blocked, `issue path "${issuePath}"; Check disabled: ${blocked}`)
    await act(() => id.fill("when-payments-fail-copy"))

    // Width applies on Enter or blur, so typing "20" over "12" never passes through width 2 and crops the layers.
    const retype = async (label, text, end) => {
      await act(() => page.getByLabel(label, { exact: true }).selectText())
      await page.keyboard.type(text)
      await page.keyboard.press(end)
    }
    await retype("Width", "20", "Enter")
    const widened = await page.getByLabel("Width", { exact: true }).inputValue()
    await retype("Width", "12", "Tab")
    await press(page.getByRole("tab", { name: "Export" }))
    const resized = await page.getByLabel("Exported level").innerText()
    record(`editor-${tag}-resize-keeps-layers`, widened === "20" && resized.includes('"..........L."') && resized.includes('".....v...>.."'), `width went to ${widened} and back to 12 by keystrokes; the ledger and the solution row survived: ${resized.includes('"..........L."') && resized.includes('".....v...>.."')}`)

    // Arrow keys move between the editor's pages, and each budget input names its part.
    await page.getByRole("tab", { name: "Export" }).focus()
    await page.keyboard.press("ArrowRight")
    const wrapped = await page.getByRole("tab", { name: "Level" }).getAttribute("aria-selected")
    await page.keyboard.press("ArrowRight")
    const rules = page.getByRole("tab", { name: "Rules" })
    const rulesFocused = await rules.evaluate((el) => el === document.activeElement)
    const budgets = await page.getByRole("textbox", { name: /^Budget for / }).count()
    record(`editor-${tag}-tabs-and-budget-names`, wrapped === "true" && (await rules.getAttribute("aria-selected")) === "true" && rulesFocused && budgets > 0, `ArrowRight wrapped to Level: ${wrapped}; then Rules selected and focused: ${rulesFocused}; ${budgets} budget inputs named "Budget for …"`)

    // A number the field rejects is marked while typed and put back on blur, so the field never shows a value the draft lacks.
    await press(page.getByRole("tab", { name: "Level" }))
    const maxTicks = page.getByLabel("Max ticks", { exact: true })
    const before = await maxTicks.inputValue()
    await act(() => maxTicks.fill("100000000"))
    const flagged = await maxTicks.getAttribute("aria-invalid")
    await page.keyboard.press("Tab")
    const seed = page.getByLabel("Seed", { exact: true })
    const seedBefore = await seed.inputValue()
    await act(() => seed.fill(""))
    await page.keyboard.press("Tab")
    const after = [await maxTicks.inputValue(), await seed.inputValue()]
    record(`editor-${tag}-number-fields-reject-bad-input`, flagged === "true" && after[0] === before && after[1] === seedBefore, `max ticks 100000000 marked invalid: ${flagged}; after blur max ticks ${after[0]} (was ${before}), seed ${after[1]} (was ${seedBefore})`)

    // A reload keeps the draft.
    await page.reload()
    await page.getByRole("tablist", { name: "Layer" }).waitFor()
    await page.getByRole("tab", { name: "Export" }).click()
    const kept = await page.getByLabel("Exported level").innerText()
    record(`editor-${tag}-reload-keeps-draft`, kept.includes('"..........L."') && kept.includes('".....v...>.."'), "after a reload the export still has the moved ledger and the new solution row")

    await press(button(page, "Check"))
    const check = page.getByRole("region", { name: "Check" })
    await check.waitFor()
    const checkText = await check.innerText()
    await check.scrollIntoViewIfNeeded()
    await shot(`editor-${tag}-check`)
    const solutionWins = (await check.locator('[data-proof="Solution"]').innerText()).includes("Won at tick")
    const counterLoses = (await check.locator('[data-proof="Counterexample 1"]').innerText()).includes("Lost at tick")
    record(`editor-${tag}-check`, checkText.startsWith("Check passed") && solutionWins && counterLoses, checkText.replace(/\s+/g, " ").slice(0, 300))

    await press(button(page, "▶ Play"))
    await page.locator("canvas[data-cell]").waitFor()
    await press(button(page, "Show solution"))
    await press(button(page, "Play"))
    await press(button(page, "8×"))
    const played = await outcome(page)
    await page.waitForTimeout(1500)
    await shot(`editor-${tag}-played`)
    record(`editor-${tag}-play-draft`, played.startsWith("Level complete"), played)
    await press(button(page, "Back to editor").first())

    await press(page.getByRole("tab", { name: "Export" }))
    const exported = await page.getByLabel("Exported level").innerText()
    await page.getByRole("button", { name: "Copy", exact: true }).scrollIntoViewIfNeeded()
    await shot(`editor-${tag}-export`)
    writeFileSync(join(args.out, `editor-${tag}-export.ts.txt`), exported)
    // A page outside a secure context has no clipboard API; Copy must say so rather than throw.
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }))
    await press(button(page, "Copy"))
    const refused = await appears(page.getByRole("status").filter({ hasText: "The browser refused" }))
    record(`editor-${tag}-copy-without-clipboard`, refused, refused ? "Copy with no clipboard API showed the select-and-copy message" : "no message")
    const proof = proveExport(exported, tag)
    record(`editor-${tag}-export-passes-pack-check`, proof.ok, proof.detail)
    record(`editor-${tag}-steps`, true, `${steps} user actions from the level screen to the export`)
    await context.close()
  }
}

// The shelf, at both viewports, on a server with no EVENT_FACTORY_PACK: one card
// per packs/*/pack.ts, routes that carry the pack id and fall back, progress
// kept per pack, and one level of each of two packs won with Show solution.
async function shelfFlow() {
  const onDisk = readdirSync("packs", { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join("packs", d.name, "pack.ts"))).length
  for (const viewport of [desktop, phone]) {
    const tag = viewport === phone ? "phone" : "desktop"
    const { context, page, shot } = await open(viewport, `shelf-${tag}`)
    const press = (locator) => (viewport === phone ? locator.tap() : locator.click())
    const cards = page.locator("li[data-pack]")
    const openable = cards.filter({ has: page.getByRole("link") })
    const hash = () => page.evaluate(() => window.location.hash)
    await page.goto(args.url)
    await cards.first().waitFor()
    await page.evaluate(() => document.fonts.ready)
    const listed = await cards.count()
    record(`shelf-${tag}-one-card-per-pack`, listed === onDisk, `${listed} cards, ${onDisk} packs/*/pack.ts on disk`)
    if (viewport === desktop && (await openable.count()) > 0) {
      // A modified click on a card is the browser's: the pack opens in a new tab and the shelf stays put.
      const [tab] = await Promise.all([context.waitForEvent("page"), openable.first().getByRole("link").click({ modifiers: ["ControlOrMeta"] })])
      await tab.waitForLoadState()
      const stayed = (await hash()) === "" && (await cards.count()) === listed
      record(`shelf-${tag}-modified-click-new-tab`, stayed && new URL(tab.url()).hash.length > 2, `new tab at ${new URL(tab.url()).hash}; shelf stayed: ${stayed}`)
      await tab.close()
    }
    const packs = []
    for (let i = 0; i < Math.min(2, await openable.count()); i++) {
      await press(openable.nth(i).getByRole("link"))
      await levelLinks(page).first().waitFor()
      packs.push({ id: decodeURIComponent((await hash()).slice(2)), title: await page.locator("h1").first().innerText(), levels: await levelLinks(page).count() })
      if (i === 0) await shot(`shelf-${tag}-levels`)
      await press(button(page, "Back to packs"))
      await cards.first().waitFor()
    }
    record(`shelf-${tag}-two-packs-open`, packs.length === 2 && packs[0].id !== packs[1].id, packs.map((p) => `${p.title} at #/${p.id}, ${p.levels} levels`).join("; ") || "fewer than two packs load")

    // An endless run starts from the shelf's level list and keeps the pack id in its route.
    const example = page.locator('li[data-pack="order-processing"]').getByRole("link")
    if ((await example.count()) > 0) {
      await press(example)
      const endless = page.locator('a[data-endless="sale-day"]')
      await endless.waitFor()
      await endless.scrollIntoViewIfNeeded()
      await press(endless)
      await page.locator("canvas[data-cell]").waitFor()
      await page.evaluate(() => document.fonts.ready)
      const at = await hash()
      await press(button(page, "Show solution"))
      await press(button(page, "Play"))
      const started = await page.waitForFunction(() => Number(document.querySelector("[data-ticks]")?.textContent) >= 20, null, { timeout: 30_000 }).then(() => true, () => false)
      const label = await page.getByText("survived", { exact: true }).isVisible()
      const { ticks } = await hud(page)
      await shot(`shelf-${tag}-endless`)
      record(`shelf-${tag}-endless-from-route`, at === "#/order-processing/sale-day/endless" && started && label, `opened ${at}; HUD label "survived" shown: ${label}, ${ticks} ticks survived`)
      await page.goto(new URL("#/", args.url).href)
      await cards.first().waitFor()
    } else record(`shelf-${tag}-endless-from-route`, false, "no order-processing card opens, so no endless run to start")
    if (packs.length < 2) {
      await context.close()
      continue
    }

    // Progress is per pack: a win stored for the first pack shows on its card only.
    const [first, second] = packs
    await press(openable.first().getByRole("link"))
    const scenario = await levelLinks(page).first().getAttribute("data-level")
    await page.evaluate(({ id, scenario }) => localStorage.setItem(`event-factory:progress:${id}`, JSON.stringify({ [scenario]: { best: 99 } })), { id: first.id, scenario })
    await page.goto(new URL("#/", args.url).href)
    await page.reload()
    await cards.first().waitFor()
    const progress = [await openable.nth(0).innerText(), await openable.nth(1).innerText()].map((t) => t.match(/\d+ of \d+ complete/)?.[0] ?? "(none)")
    await shot(`shelf-${tag}`)
    record(`shelf-${tag}-progress-per-pack`, progress[0] === `1 of ${first.levels} complete` && progress[1] === `0 of ${second.levels} complete`, `cards say "${progress[0]}" and "${progress[1]}"`)
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    record(`shelf-${tag}-no-sideways-scroll`, fits, `shelf fits the viewport: ${fits}`)

    // A route naming no pack shows the shelf; one naming no level shows that pack's level list.
    await page.goto(new URL("#/no-such-pack/no-such-level", args.url).href)
    const fellBack = await appears(cards.first())
    await page.goto(new URL(`#/${encodeURIComponent(second.id)}/no-such-level`, args.url).href)
    const listFallback = (await appears(levelLinks(page).first())) && (await page.locator("h1").first().innerText()) === second.title
    record(`shelf-${tag}-routes-fall-back`, fellBack && listFallback, `unknown pack showed the shelf: ${fellBack}; unknown level showed ${second.title}'s levels: ${listFallback}`)

    for (const [n, pack] of packs.entries()) {
      await page.goto(new URL("#/", args.url).href)
      await press(openable.nth(n).getByRole("link"))
      await press(levelLinks(page).first())
      await page.locator("canvas[data-cell]").waitFor()
      await page.evaluate(() => document.fonts.ready)
      const at = await hash()
      const routed = at.startsWith(`#/${encodeURIComponent(pack.id)}/`) && at.length > pack.id.length + 3
      await press(button(page, "Show solution"))
      await press(button(page, "Play"))
      await press(button(page, "8×"))
      const text = await outcome(page)
      await page.waitForTimeout(1500)
      await shot(`shelf-${tag}-pack-${n + 1}-won`)
      record(`shelf-${tag}-pack-${n + 1}-level-wins`, routed && text.startsWith("Level complete"), `${pack.title} at ${at}: ${text}`)
      if (n === 1) {
        // Jumping straight to the first pack's level of the same id starts that level afresh, with nothing carried over from this win.
        const scenario = at.slice(`#/${encodeURIComponent(pack.id)}/`.length)
        await page.evaluate((h) => (window.location.hash = h), `#/${encodeURIComponent(first.id)}/${scenario}`)
        await page.waitForTimeout(500)
        const shared = await appears(page.locator("canvas[data-cell]"))
        const fresh = shared && (await button(page, "Restart").first().isDisabled()) && (await page.getByRole("heading", { name: /^Level (complete|lost)/ }).count()) === 0
        record(`shelf-${tag}-pack-switch-fresh-level`, !shared || fresh, shared ? `#/${first.id}/${scenario} opened fresh: ${fresh}` : `${first.title} has no level ${scenario}, so there is no jump to check`)
      }
      if (n === 0) {
        await press(button(page, "Edit a copy"))
        await page.getByRole("tablist", { name: "Layer" }).waitFor()
        const edit = await hash()
        record(`shelf-${tag}-editor-under-pack`, edit.startsWith(`#/${encodeURIComponent(pack.id)}/:edit/`), `Edit a copy opened ${edit}`)
      }
    }
    await context.close()
  }
}

/** Pastes an exported level into a scratch copy of the example pack outside packs/ and runs pack:check on it. */
function proveExport(exported, tag) {
  const repo = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), `ef-export-${tag}-`))
  const pack = readFileSync(resolve(repo, "packs/order-processing/pack.ts"), "utf8")
  const end = pack.lastIndexOf("\n  ],\n});")
  if (end === -1) return { ok: false, detail: "could not find the end of scenarios in the example pack" }
  writeFileSync(join(dir, "pack.ts"), `${pack.slice(0, end)}\n${exported}${pack.slice(end)}`)
  // The pack imports @event-factory/engine/author, which resolves through the workspace's packs/node_modules.
  symlinkSync(resolve(repo, "packs/node_modules"), join(dir, "node_modules"))
  const run = spawnSync("pnpm", ["pack:check", dir], { cwd: repo, encoding: "utf8" })
  writeFileSync(join(args.out, `editor-${tag}-pack-check.txt`), `${run.stdout}${run.stderr}\nexit ${run.status}\n`)
  const line = run.stdout.split("\n").find((l) => l.includes("when-payments-fail-copy")) ?? "(no line for the exported level)"
  return { ok: run.status === 0 && line.startsWith("✓"), detail: `pack:check ${dir} exited ${run.status}: ${line.trim()}` }
}

for (const [name, run] of Object.entries(flows)) {
  if (args.flow === "all" ? !inAll(name) : args.flow !== name) continue
  try {
    await run()
  } catch (error) {
    await current?.page.screenshot({ path: join(args.out, `${name}-error.png`) }).catch(() => {})
    record(name, false, String(error).split("\n")[0])
  }
}
record("console", errors.length === 0, errors.length === 0 ? "no page errors" : errors.join(" | "))

for (const context of opened) await context.close().catch(() => {})
await browser.close()
writeFileSync(join(args.out, "results.json"), JSON.stringify({ results, errors }, null, 2))
process.exit(results.every((r) => r.ok) ? 0 : 1)
