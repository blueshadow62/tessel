import type { Project } from "../model";
import { activeChanges, formatChangeNotice } from "../engine/daily";

/**
 * Render a crisp, shareable "이번 주 바뀐 수업" PNG card using native Canvas 2D
 * (zero external libraries). Ready for KakaoTalk / CoolMessenger / classroom notice.
 */
export async function renderChangedNoticePng(project: Project, weekLabel: string, locale = "ko"): Promise<ArrayBuffer> {
  const changes = activeChanges(project);
  const width = 960;
  const rowH = 44;
  const headerH = 88;
  const pad = 28;
  const rows = Math.max(1, changes.length);
  const height = headerH + pad * 2 + rows * rowH + 36;

  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2);

  ctx.fillStyle = "#F5F7FA";
  ctx.fillRect(0, 0, width, height);

  // Header bar (Indigo brand)
  ctx.fillStyle = "#5046E5";
  ctx.fillRect(0, 0, width, headerH);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = 'bold 22px "Malgun Gothic", "Segoe UI", sans-serif';
  ctx.fillText(
    locale === "ko" ? `${project.school.name} · 이번 주 바뀐 수업 안내` : `${project.school.name} · Weekly Class Changes`,
    pad,
    38,
  );
  ctx.font = '14px "Malgun Gothic", "Segoe UI", sans-serif';
  ctx.fillStyle = "#E0E7FF";
  ctx.fillText(weekLabel, pad, 64);

  // Rows
  let y = headerH + pad;
  if (changes.length === 0) {
    ctx.fillStyle = "#5B6478";
    ctx.font = '15px "Malgun Gothic", "Segoe UI", sans-serif';
    ctx.fillText(locale === "ko" ? "이번 주 변경된 수업이 없습니다." : "No class changes recorded.", pad, y + 26);
  } else {
    for (const ch of changes) {
      const bg =
        ch.type === "makeup" || ch.type === "substitute"
          ? ch.paid
            ? "#FFEDD5"
            : "#E0F2FE"
          : ch.type === "cancel"
            ? "#F1F5F9"
            : "#FEF3C7";
      const accent =
        ch.type === "makeup" || ch.type === "substitute"
          ? ch.paid
            ? "#F37021"
            : "#0284C7"
          : ch.type === "cancel"
            ? "#64748B"
            : "#D97706";

      ctx.fillStyle = bg;
      ctx.fillRect(pad, y, width - pad * 2, rowH - 8);
      ctx.fillStyle = accent;
      ctx.fillRect(pad, y, 5, rowH - 8);

      ctx.fillStyle = "#1E2433";
      ctx.font = '13.5px "Malgun Gothic", "Segoe UI", sans-serif';
      ctx.fillText(formatChangeNotice(project, ch, locale), pad + 16, y + 23);
      y += rowH;
    }
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas PNG failed"))), "image/png"),
  );
  return blob.arrayBuffer();
}
