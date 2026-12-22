/**
 * Dashboard connection-list memoization wiring (decolua/9router#6100 slice 1).
 *
 * Large pools re-rendered every row on any parent update because rows were
 * unmemoized and parents passed fresh inline closures capturing row index.
 * Rows are now memoized and receive stable, id/index-explicit callbacks;
 * row-local cooldown tickers stay row-local so parent renders no longer
 * cascade. Virtualization remains future work (variable row heights).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
const rowPage = read("src/app/(dashboard)/dashboard/providers/[id]/ConnectionRow.js");
const card = read("src/app/(dashboard)/dashboard/providers/components/ConnectionsCard.js");
const page = read("src/app/(dashboard)/dashboard/providers/[id]/page.js");

describe("connection row memoization contract", () => {
  it("memoizes both ConnectionRow implementations", () => {
    expect(rowPage).toContain("export default memo(ConnectionRow)");
    expect(card).toContain("const MemoConnectionRow = memo(ConnectionRow)");
    expect(card).toContain("<MemoConnectionRow");
  });

  it("rows receive explicit index/id arguments instead of capturing closures", () => {
    for (const src of [rowPage, card]) {
      expect(src).toContain("onMoveUp(index)");
      expect(src).toContain("onDelete(connection.id)");
      expect(src).toContain("onToggleActive(connection.id, v)");
      expect(src).toContain("onUpdateProxy(connection.id,");
    }
    expect(rowPage).toContain("onEdit(connection)");
  });

  it("parents pass stable useCallback handlers to rows", () => {
    expect(page).toContain('const handleMoveUp = useCallback((index) => handleSwapPriority(index, index - 1), [handleSwapPriority])');
    expect(page).toContain("onMoveUp={handleMoveUp}");
    expect(page).toContain("onToggleActive={handleUpdateConnectionStatus}");
    expect(page).toContain("index={pageStart + offset}");
    expect(card).toContain("const handleMoveUp = useCallback((index) => handleSwapPriority(index, index - 1), [handleSwapPriority])");
    expect(card).toContain("onMoveUp={handleMoveUp}");
  });
});
