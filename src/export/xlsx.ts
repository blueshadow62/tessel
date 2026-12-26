import type { Change, Project } from "../model";
import { Occupancy } from "../engine/occupancy";
import { activeChanges, getMondayOfWeek, resolveWeek } from "../engine/daily";

async function loadWorkbook() {
  const mod = await import("exceljs");
  return ((mod as unknown as { default?: typeof mod }).default ?? mod).Workbook;
}

/** 1) Class-Change Request Form .xlsx (with 계/부장/교감/교장 approval header). */
export async function buildChangeFormXlsx(project: Project, changes: Change[], applicant = ""): Promise<ArrayBuffer> {
  const Workbook = await loadWorkbook();
  const wb = new Workbook();
  const ws = wb.addWorksheet("수업변경신청서", {
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 1 },
  });

  const classMap = new Map(project.classes.map((c) => [c.id, `${c.grade}-${c.number}`]));
  ws.mergeCells("A1:M1");
  ws.getCell("A1").value = "수 업 변 경 신 청 서";
  ws.getCell("A1").font = { size: 16, bold: true };
  ws.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };
  ws.getRow(1).height = 30;

  ws.getCell("J3").value = "계";
  ws.getCell("K3").value = "부장";
  ws.getCell("L3").value = "교감";
  ws.getCell("M3").value = "교장";
  ws.getRow(4).height = 32;

  ws.mergeCells("A5:B5");
  ws.getCell("A5").value = "신청 교사";
  ws.mergeCells("C5:G5");
  ws.getCell("C5").value = applicant;
  ws.mergeCells("H5:I5");
  ws.getCell("H5").value = "학교명";
  ws.mergeCells("J5:M5");
  ws.getCell("J5").value = project.school.name;

  ws.mergeCells("A7:A8");
  ws.getCell("A7").value = "학반";
  ws.mergeCells("B7:F7");
  ws.getCell("B7").value = "변경 전";
  ws.mergeCells("G7:K7");
  ws.getCell("G7").value = "변경 후";
  ws.mergeCells("L7:L8");
  ws.getCell("L7").value = "종류";
  ws.mergeCells("M7:M8");
  ws.getCell("M7").value = "비고/사유";

  const subHeaders = ["", "날짜", "교시", "과목", "교사", "특별실", "날짜", "교시", "과목", "교사", "특별실"];
  subHeaders.forEach((h, idx) => {
    if (idx > 0) ws.getCell(8, idx + 1).value = h;
  });

  let rowIdx = 9;
  for (const ch of changes) {
    const count = Math.max(ch.before.length, ch.after.length, 1);
    for (let i = 0; i < count; i++) {
      const bef = ch.before[i];
      const aft = ch.after[i];
      const bSum = bef ? Occupancy.partsSummary(bef.parts, project) : { subject: "", teacher: "", room: "" };
      const aSum = aft ? Occupancy.partsSummary(aft.parts, project) : { subject: "", teacher: "", room: "" };
      const clId = bef?.parts[0]?.classes[0] ?? aft?.parts[0]?.classes[0];
      const kind =
        ch.type === "makeup" || ch.type === "substitute"
          ? ch.paid
            ? "보강(유급)"
            : "보강(무급)"
          : ch.type === "swap"
            ? "교환"
            : ch.type === "cancel"
              ? "결강"
              : "교실변경";
      ws.addRow([
        clId ? (classMap.get(clId) ?? "") : "",
        bef?.date ?? "",
        bef ? `${bef.period + 1}` : "",
        bSum.subject,
        bSum.teacher,
        bSum.room ?? "",
        aft?.date ?? "",
        aft ? `${aft.period + 1}` : "",
        aSum.subject,
        aSum.teacher,
        aSum.room ?? "",
        kind,
        ch.reason,
      ]);
      rowIdx++;
    }
  }

  const thin = { style: "thin", color: { argb: "FF94A3B8" } } as const;
  for (let r = 3; r < rowIdx; r++) {
    ws.getRow(r).eachCell({ includeEmpty: true }, (cell, col) => {
      if (r === 3 || r === 4) {
        if (col >= 10 && col <= 13) cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      } else if (r >= 7) {
        cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      }
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    });
  }
  ws.columns.forEach((c) => (c.width = 10));
  return new Uint8Array(await wb.xlsx.writeBuffer()).slice().buffer;
}

/** 2) Monthly Paid Makeup Settlement .xlsx (행정실 제출용 월말 유급 보강 정산표). */
export async function buildPaidSettlementXlsx(project: Project, yearMonth: string): Promise<ArrayBuffer> {
  const Workbook = await loadWorkbook();
  const wb = new Workbook();
  const ws = wb.addWorksheet("유급보강정산");
  const classMap = new Map(project.classes.map((c) => [c.id, `${c.grade}-${c.number}`]));

  ws.addRow([`${project.school.name} ${yearMonth} 유급 보강 정산표`]).font = { bold: true, size: 14 };
  ws.addRow(["보강 교사", "날짜", "교시", "학반", "과목", "원담당 교사", "사유"]).font = { bold: true };

  const paidRows = activeChanges(project).filter(
    (c) => (c.type === "makeup" || c.type === "substitute") && c.paid === true,
  );
  const teacherCount = new Map<string, number>();

  for (const ch of paidRows) {
    for (let i = 0; i < ch.after.length; i++) {
      const aft = ch.after[i]!;
      if (yearMonth && !aft.date.startsWith(yearMonth)) continue;
      const bef = ch.before[i];
      const aSum = Occupancy.partsSummary(aft.parts, project);
      const bSum = bef ? Occupancy.partsSummary(bef.parts, project) : { subject: "", teacher: "" };
      const cl = aft.parts[0]?.classes[0] ? (classMap.get(aft.parts[0].classes[0]) ?? "") : "";
      ws.addRow([aSum.teacher, aft.date, `${aft.period + 1}교시`, cl, aSum.subject, bSum.teacher, ch.reason]);
      teacherCount.set(aSum.teacher, (teacherCount.get(aSum.teacher) ?? 0) + 1);
    }
  }

  ws.addRow([]);
  ws.addRow(["교사별 합계", "유급 보강 시수"]).font = { bold: true };
  for (const [name, cnt] of [...teacherCount.entries()].sort((a, b) => b[1] - a[1])) {
    ws.addRow([name, cnt]);
  }
  ws.columns.forEach((c) => (c.width = 14));
  return new Uint8Array(await wb.xlsx.writeBuffer()).slice().buffer;
}

export interface NeisColumnMap {
  gradeCol: number;
  classCol: number;
  dayCol: number;
  periodCol: number;
  subjectCol: number;
  teacherCol: number;
  roomCol: number;
  headerRow: number;
}

/** Auto-detect column indices from an uploaded official NEIS .xlsx template. */
export async function inspectNeisTemplate(buffer: ArrayBuffer): Promise<{ sheetName: string; headers: string[]; map: NeisColumnMap }> {
  const Workbook = await loadWorkbook();
  const wb = new Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("Empty template workbook");

  let headerRow = 1;
  let headers: string[] = [];
  for (let r = 1; r <= Math.min(10, ws.rowCount); r++) {
    const vals = (ws.getRow(r).values as unknown[]).slice(1).map((v) => String(v ?? "").trim());
    if (vals.some((v) => /요일|교시|과목/.test(v))) {
      headerRow = r;
      headers = vals;
      break;
    }
  }
  const find = (re: RegExp) => {
    const idx = headers.findIndex((h) => re.test(h));
    return idx >= 0 ? idx + 1 : 0; // 1-based Excel column
  };
  return {
    sheetName: ws.name,
    headers,
    map: {
      headerRow,
      gradeCol: find(/학년|grade/i),
      classCol: find(/^반$|학반|class/i),
      dayCol: find(/요일|day/i),
      periodCol: find(/교시|period/i),
      subjectCol: find(/과목|교과|subject/i),
      teacherCol: find(/교사|담당|teacher/i),
      roomCol: find(/특별실|강의실|교실|room/i),
    },
  };
}

/**
 * Dynamic NEIS Export: preserves the uploaded official template's sheets, headers,
 * and formatting, filling rows according to the auto-detected or user-adjusted column map.
 */
export async function fillNeisTemplate(
  project: Project,
  templateBuffer: ArrayBuffer | null,
  customMap?: Partial<NeisColumnMap>,
): Promise<ArrayBuffer> {
  const Workbook = await loadWorkbook();
  const wb = new Workbook();
  let ws;
  let map: NeisColumnMap;

  if (templateBuffer) {
    await wb.xlsx.load(templateBuffer);
    ws = wb.worksheets[0]!;
    const detected = await inspectNeisTemplate(templateBuffer);
    map = { ...detected.map, ...customMap };
    // Clear existing sample data rows below header
    while (ws.rowCount > map.headerRow) ws.spliceRows(map.headerRow + 1, 1);
  } else {
    ws = wb.addWorksheet("NEIS기초시간표");
    ws.addRow(["학년", "반", "요일", "교시", "과목명", "교사명", "특별실"]).font = { bold: true };
    map = { headerRow: 1, gradeCol: 1, classCol: 2, dayCol: 3, periodCol: 4, subjectCol: 5, teacherCol: 6, roomCol: 7 };
  }

  const dayNames = ["월", "화", "수", "목", "금", "토"];
  const assignMap = new Map(project.assignments.map((a) => [a.id, a]));
  const classMap = new Map(project.classes.map((c) => [c.id, c]));
  const subMap = new Map(project.subjects.map((s) => [s.id, s]));
  const tcMap = new Map(project.teachers.map((tc) => [tc.id, tc.name]));
  const rmMap = new Map(project.rooms.map((r) => [r.id, r.name]));

  let rIdx = map.headerRow + 1;
  for (const lesson of project.lessons) {
    if (lesson.slot === null) continue;
    const a = assignMap.get(lesson.assignment);
    if (!a) continue;
    const day = Math.floor(lesson.slot / project.school.maxPeriods);
    const startP = lesson.slot % project.school.maxPeriods;
    for (let off = 0; off < lesson.duration; off++) {
      for (const p of a.parts) {
        const sub = subMap.get(p.subject);
        const tc = p.teachers.map((id) => tcMap.get(id) ?? "").filter(Boolean).join(",");
        const rm = p.rooms.map((id) => rmMap.get(id) ?? "").filter(Boolean).join(",");
        for (const clId of p.classes) {
          const cl = classMap.get(clId);
          if (!cl) continue;
          const row = ws.getRow(rIdx++);
          if (map.gradeCol > 0) row.getCell(map.gradeCol).value = cl.grade;
          if (map.classCol > 0) row.getCell(map.classCol).value = cl.number;
          if (map.dayCol > 0) row.getCell(map.dayCol).value = dayNames[day] ?? String(day + 1);
          if (map.periodCol > 0) row.getCell(map.periodCol).value = startP + off + 1;
          if (map.subjectCol > 0) row.getCell(map.subjectCol).value = sub?.official ?? sub?.short ?? "";
          if (map.teacherCol > 0) row.getCell(map.teacherCol).value = tc;
          if (map.roomCol > 0) row.getCell(map.roomCol).value = rm;
        }
      }
    }
  }
  return new Uint8Array(await wb.xlsx.writeBuffer()).slice().buffer;
}

/** 3) Full Weekly / Base Timetable .xlsx export (supports class or teacher view). */
export async function buildTimetableXlsx(project: Project, mondayIso?: string): Promise<ArrayBuffer> {
  const Workbook = await loadWorkbook();
  const wb = new Workbook();
  const ws = wb.addWorksheet("시간표");
  const monday = mondayIso ? getMondayOfWeek(mondayIso) : null;
  const resolved = monday ? resolveWeek(project, monday) : null;
  const days = project.school.days;
  const maxP = project.school.maxPeriods;
  const dayNames = ["월", "화", "수", "목", "금", "토"];

  ws.addRow([`${project.school.name} ${project.school.year}학년도 ${project.school.semester}학기 시간표`]).font = { bold: true, size: 14 };
  const hdr = ["학반"];
  for (let d = 0; d < days; d++) {
    for (let p = 0; p < maxP; p++) hdr.push(`${dayNames[d]}${p + 1}`);
  }
  ws.addRow(hdr).font = { bold: true };

  const assignMap = new Map(project.assignments.map((a) => [a.id, a]));
  const baseGrid = new Map<string, string>();
  for (const l of project.lessons) {
    if (l.slot === null) continue;
    const a = assignMap.get(l.assignment);
    if (!a) continue;
    const sum = Occupancy.partsSummary(a.parts, project);
    for (const clId of new Set(a.parts.flatMap((p) => p.classes))) {
      for (let off = 0; off < l.duration; off++) {
        baseGrid.set(`${clId}:${l.slot + off}`, `${sum.subject}\n${sum.teacher}`);
      }
    }
  }

  for (const cl of project.classes) {
    const rowVals: string[] = [`${cl.grade}-${cl.number}`];
    for (let d = 0; d < days; d++) {
      for (let p = 0; p < maxP; p++) {
        if (resolved && monday) {
          const dt = new Date(monday);
          dt.setDate(dt.getDate() + d);
          const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
          const cell = resolved.get(`${cl.id}:${iso}:${p}`);
          if (cell?.activeParts) {
            const sum = Occupancy.partsSummary(cell.activeParts, project);
            const tag = cell.state === "paid" ? "[보강(유)]\n" : cell.state === "unpaid" ? "[보강(무)]\n" : "";
            rowVals.push(`${tag}${sum.subject}\n${sum.teacher}`);
          } else if (cell?.state === "slashed" && cell.baseParts) {
            const sum = Occupancy.partsSummary(cell.baseParts, project);
            rowVals.push(`(결강)${sum.subject}`);
          } else {
            rowVals.push("");
          }
        } else {
          rowVals.push(baseGrid.get(`${cl.id}:${d * maxP + p}`) ?? "");
        }
      }
    }
    const row = ws.addRow(rowVals);
    row.height = 36;
  }
  ws.columns.forEach((c) => (c.width = 9));
  return new Uint8Array(await wb.xlsx.writeBuffer()).slice().buffer;
}
