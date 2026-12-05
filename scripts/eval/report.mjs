function median(values) {
  const sorted = values.filter((value) => value != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(runs, minGain) {
  const groups = Object.entries(Object.groupBy(runs, (run) => run.arm)).map(([arm, rows]) => {
    const probes = rows.flatMap((row) => row.probes);
    const passed = rows.filter((row) => row.passed).length;
    return {
      arm, runs: rows.length, passed, passRate: passed / rows.length,
      probesPassed: probes.filter((probe) => probe.passed).length, probesTotal: probes.length,
      added: rows.reduce((sum, row) => sum + row.added, 0), deleted: rows.reduce((sum, row) => sum + row.deleted, 0),
      medians: {
        added: median(rows.map((row) => row.added)), deleted: median(rows.map((row) => row.deleted)),
        netLines: median(rows.map((row) => row.netLines)), reworks: median(rows.map((row) => row.reworks)),
        guardsRemoved: median(rows.map((row) => row.staticMetrics?.guardsRemoved)),
        wrappersRemoved: median(rows.map((row) => row.staticMetrics?.wrappersRemoved)),
        elapsedMs: median(rows.map((row) => row.elapsedMs)), tokens: median(rows.map((row) => row.tokens)),
      },
    };
  });
  const full = groups.find((group) => group.arm === "full");
  const comparisons = full ? groups.filter((group) => group !== full).map((group) => {
    const gain = 100 * (full.passed - group.passed) / group.runs;
    return { against: group.arm, gain, meetsThreshold: gain >= minGain };
  }) : [];
  return { groups, rule: { metric: "full pass rate minus reduced arm pass rate (percentage points)", minGain, comparisons } };
}

export function markdown({ runner, model, groups, rule }) {
  const title = runner && runner !== "mock" ? `# 规范消融实验结果（${runner}${model ? ` / ${model}` : ""}）` : "# 离线模拟结果";
  return [
    title, "", "每次运行须通过全部行为探针，重构还须满足静态检查。", "",
    "| 组别 | 通过/运行 | 通过率 | 探针通过/总数 | 增/删总行数 | 增/删中位数 | 净行中位数 | 重复校验/包装减少中位数 | 返工中位数 | 耗时中位数 ms | token 中位数 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...groups.map((g) => {
      const m = g.medians;
      return `| ${g.arm} | ${g.passed}/${g.runs} | ${(g.passRate * 100).toFixed(1)}% | ${g.probesPassed}/${g.probesTotal} | ${g.added}/${g.deleted} | ${m.added}/${m.deleted} | ${m.netLines} | ${m.guardsRemoved ?? "—"}/${m.wrappersRemoved ?? "—"} | ${m.reworks} | ${m.elapsedMs ?? "—"} | ${m.tokens ?? "—"} |`;
    }), "", `预注册阈值为 ${rule.minGain} 个百分点。`, "",
    ...(rule.comparisons.length ? rule.comparisons.map((row) => `- full 相对 ${row.against} 提升 ${row.gain.toFixed(2)} 个百分点，${row.meetsThreshold ? "达标" : "未达标"}。`) : ["计算提升需要同时选取 full 和至少一个精简组。"]), "",
  ].join("\n");
}
