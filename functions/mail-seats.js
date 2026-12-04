// Схема зала для писем: SVG почтовики вырезают, поэтому таблица.
// Общий модуль для ticket (confirm) и reminder.
const escapeHtml = require('./mail').escapeHtml;

const SEAT_CELL_PX = 20;

function buildSeatsTable(hall, zones, chairs, bookedChairIds) {
  const cols = Number(hall.gridCols) || 0;
  const rows = Number(hall.gridRows) || 0;
  if (cols <= 0 || rows <= 0) {
    return '';
  }

  const chairByCell = new Map();
  for (const chair of chairs) {
    chairByCell.set(`${Number(chair.gridX)},${Number(chair.gridY)}`, chair);
  }

  const zoneAt = (x, y) =>
    zones.find(
      (zone) =>
        x >= Number(zone.gridX) &&
        x < Number(zone.gridX) + Number(zone.width) &&
        y >= Number(zone.gridY) &&
        y < Number(zone.gridY) + Number(zone.height)
    );

  const cell = (content, background, color, weight = 'normal') =>
    `<td width="${SEAT_CELL_PX}" height="${SEAT_CELL_PX}" align="center" valign="middle" ` +
    `style="width:${SEAT_CELL_PX}px;height:${SEAT_CELL_PX}px;padding:0;border:1px solid #ffffff;` +
    `background:${background};color:${color};font-family:Arial,Helvetica,sans-serif;font-size:9px;` +
    `font-weight:${weight};line-height:1.1;">` +
    `${content}</td>`;

  const parts = [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" ' +
      'style="border-collapse:collapse;margin:0 auto;">',
  ];

  for (let y = 0; y < rows; y += 1) {
    parts.push('<tr>');
    for (let x = 0; x < cols; x += 1) {
      const chair = chairByCell.get(`${x},${y}`);

      if (chair) {
        const isBooked = bookedChairIds.has(chair.id);
        const label = escapeHtml(chair.label || String(chair.number));
        parts.push(
          isBooked
            ? cell(label, '#f0b100', '#000000', 'bold')
            : cell(label, '#3f3f46', '#e4e4e7')
        );
        continue;
      }

      const zone = zoneAt(x, y);
      if (zone) {
        const isTopLeft = x === Number(zone.gridX) && y === Number(zone.gridY);
        const color = /^#[0-9a-fA-F]{6}$/.test(zone.color || '') ? zone.color : '#e4e4e7';
        parts.push(cell(isTopLeft ? escapeHtml(zone.label) : '', color, '#52525b'));
        continue;
      }

      parts.push(cell('', '#ffffff', '#ffffff'));
    }
    parts.push('</tr>');
  }

  parts.push('</table>');
  return parts.join('');
}

module.exports = { buildSeatsTable };
