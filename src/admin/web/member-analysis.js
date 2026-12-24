const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=value=>new Intl.NumberFormat('vi-VN').format(Number(value)||0);
const text=value=>typeof value==='string'?value:'';
const number=value=>Number.isFinite(Number(value))?Math.max(0,Number(value)):0;
const DAY=86400000;

export function summarizeMember(data) {
  const parsed=Date.parse(data.observedAt),observed=Number.isFinite(parsed)?parsed:Date.now();
  const today=Math.floor((observed+7*3600000)/DAY)*DAY;
  const days=Array.from({length:28},(_,i)=>({date:new Date(today-(28-i)*DAY).toISOString().slice(0,10),count:0}));
  const topics=new Map();
  const rows=data.branches.map(branch=>{
    const daily=branch.archive?.daily||{};
    days.forEach(day=>{day.count+=number(daily[day.date]);});
    const prior=days.slice(0,14).reduce((n,day)=>n+number(daily[day.date]),0);
    const recent=days.slice(14).reduce((n,day)=>n+number(daily[day.date]),0);
    const interests=Array.isArray(branch.profile?.interests)?branch.profile.interests.filter(v=>typeof v==='string'&&v.trim()).slice(0,30):[];
    for(const label of interests){
      const key=label.trim().replace(/\s+/g,' ').toLocaleLowerCase('vi');
      const topic=topics.get(key)||{label:label.trim(),sources:[]};
      if(!topic.sources.some(source=>source.key===branch.key))topic.sources.push({key:branch.key,title:branch.title});
      topics.set(key,topic);
    }
    return {...branch,prior,recent,interests};
  }).sort((a,b)=>number(b.archive?.count)-number(a.archive?.count));
  return {rows,days,archive:rows.reduce((n,r)=>n+number(r.archive?.count),0),interactions:rows.reduce((n,r)=>n+number(r.interactions),0),
    analyzed:rows.reduce((n,r)=>n+number(r.analyzed),0),ready:rows.filter(r=>r.profile).length,
    missing:rows.filter(r=>!r.profile&&r.archive).length,undated:rows.reduce((n,r)=>n+number(r.archive?.undated),0),
    prior:days.slice(0,14).reduce((n,d)=>n+d.count,0),recent:days.slice(14).reduce((n,d)=>n+d.count,0),
    topics:[...topics.values()].sort((a,b)=>b.sources.length-a.sources.length||a.label.localeCompare(b.label,'vi'))};
}

export function renderMemberAnalysis(data) {
  const summary=summarizeMember(data),user=data.member.userId;
  const link=(key,title)=>`<button class="btn btn-ghost" data-member-group="${esc(key)}" data-member-id="${esc(user)}">${esc(title)}</button>`;
  const delta=summary.recent-summary.prior;
  const assessment=summary.recent+summary.prior<6?'Mẫu còn ít để đánh giá xu hướng.':!summary.prior?'Kỳ trước chưa ghi nhận tin; chưa có nền so sánh tỷ lệ.':delta===0?'Hai kỳ có cùng số tin được ghi nhận.':`${delta>0?'Tăng':'Giảm'} ${fmt(Math.abs(delta))} tin trong mẫu so với kỳ trước.`;
  const max=Math.max(1,...summary.days.map(d=>d.count));
  const chart=summary.days.some(d=>d.count)?`<svg viewBox="0 0 700 140" role="img" aria-label="Số tin archive theo ngày, 28 ngày trọn vẹn, múi giờ UTC cộng 7"><line x1="0" y1="112" x2="700" y2="112"/>${summary.days.map((day,i)=>{const height=Math.round(day.count/max*90);return `<rect x="${i*25+3}" y="${112-height}" width="18" height="${height}" class="${i<14?'prior':'recent'}"><title>${day.date}: ${fmt(day.count)} tin</title></rect>`;}).join('')}<text x="3" y="135">${summary.days[0].date}</text><text x="350" y="135">${summary.days[14].date}</text><text x="697" y="135" text-anchor="end">${summary.days[27].date}</text></svg>`:'<p class="note">Chưa ghi nhận tin trong 28 ngày này ở phần archive đã quét.</p>';
  return `<section class="member-analysis" aria-label="Phân tích tổng hợp thành viên"><div class="section-title"><h2>Phân tích tổng hợp xuyên nhóm</h2><span>${summary.rows.length} nhánh có bằng chứng</span></div>
    <div class="member-analysis-metrics">${[[summary.archive,'Tin archive đã thấy'],[summary.interactions,'Hội thoại bot đã lưu'],[summary.analyzed,'Tin/lượt đã phân tích theo hồ sơ'],[`${summary.ready}/${summary.rows.length}`,'Nhánh có hồ sơ']].map(([n,label])=>`<div><strong>${esc(typeof n==='number'?fmt(n):n)}</strong><span>${label}</span></div>`).join('')}</div>
    <p class="note">Archive và hội thoại bot có thể trùng nguồn, không cộng thành tổng tin duy nhất. Số phân tích lấy từ từng hồ sơ, không phải tỷ lệ đã phân tích toàn bộ Telegram.</p>
    <div class="member-assessment"><h3>Đánh giá dữ liệu hiện có</h3><p>${summary.ready?`Đã có hồ sơ ở ${summary.ready} nhánh; ${summary.missing} nhánh có tin archive còn thiếu hồ sơ.`:'Chưa có hồ sơ để tổng hợp cách giao tiếp; có thể dùng nút bổ sung hồ sơ phía trên.'}</p>
    ${summary.rows[0]?.archive?.count?`<p>Nhóm có nhiều tin nhất trong phần đang xét: ${link(summary.rows[0].key,summary.rows[0].title)} · ${fmt(summary.rows[0].archive.count)} tin.</p>`:''}
    ${data.limited||data.unreadable?'<p class="task-warning">Phạm vi quét chưa đầy đủ hoặc có nguồn chưa đọc được; bảng và xu hướng chỉ đại diện phần đã đọc.</p>':''}
    <p class="note">Nhận xét giao tiếp bên dưới đến từ hồ sơ từng nhóm. Tổng hợp này không đánh giá tính cách, tâm lý hay suy ra thông tin riêng tư.</p></div>
    <div class="member-trend"><h3>Xu hướng tin đã ghi nhận · 28 ngày</h3><div class="result-meta"><span>14 ngày trước: <strong>${fmt(summary.prior)}</strong></span><span>14 ngày gần đây: <strong>${fmt(summary.recent)}</strong></span></div><p>${assessment}</p>${chart}
    <p class="note">Từ ${summary.days[0].date} đến ${summary.days[27].date}, UTC+07:00; không tính hôm nay vì ngày chưa kết thúc. Đây là xu hướng của dữ liệu đã thu thập; số 0 không chứng minh thành viên không hoạt động.${summary.undated?` Có ${fmt(summary.undated)} tin thiếu ngày hợp lệ, chưa đưa vào biểu đồ.`:''}</p>
    <details><summary>Xem số liệu từng ngày</summary><div class="member-daily">${summary.days.map(day=>`<span>${day.date}<strong>${fmt(day.count)}</strong></span>`).join('')}</div></details></div>
    <details open class="member-comparison"><summary>Bảng so sánh các nhóm (${summary.rows.length})</summary><div class="table-wrap"><table><thead><tr><th>NHÓM / NGUỒN HỒ SƠ</th><th>TIN ARCHIVE</th><th>HỘI THOẠI BOT</th><th>ĐÃ PHÂN TÍCH</th><th>14 NGÀY TRƯỚC → GẦN ĐÂY</th><th>GIAO TIẾP / CHỦ ĐỀ</th></tr></thead><tbody>${summary.rows.map(row=>{
      const style=row.profile?.communicationStyle||{};
      const status=row.profile?`Có hồ sơ · ${row.profileSource==='archive'?'archive':row.profileSource==='bot'?'hội thoại bot':'nguồn đã lưu'}`:row.profileStatus==='insufficient'?'Chưa đủ mẫu/bằng chứng':row.archive?'Chưa phân tích':'Chưa có nguồn archive';
      return `<tr><td>${link(row.key,row.title)}<small class="secondary">${esc(status)}</small></td><td>${fmt(row.archive?.count)}</td><td>${fmt(row.interactions)}</td><td>${fmt(row.analyzed)}</td><td>${fmt(row.prior)} → ${fmt(row.recent)}</td><td><p>${esc(text(style.tone)||'Chưa ghi nhận giọng điệu')}</p>${text(style.preferredLength)?`<p>Độ dài: ${esc(style.preferredLength)}</p>`:''}${text(style.addressing)?`<p>Xưng hô: ${esc(style.addressing)}</p>`:''}<small>${esc(row.interests.join(' · ')||'Chưa ghi nhận chủ đề')}</small></td></tr>`;
    }).join('')}</tbody></table></div></details>
    <details class="member-topics"><summary>Chủ đề đã được ghi nhận (${summary.topics.length})</summary><p class="note">Gộp các nhãn văn bản trùng nhau từ hồ sơ; số nhóm không phải số lần nhắc chủ đề. Chọn nhóm để đối chiếu nguồn.</p>${summary.topics.slice(0,20).map(topic=>`<div><strong>${esc(topic.label)}</strong><span> · ${topic.sources.length} nhóm</span><p>${topic.sources.map(source=>link(source.key,source.title)).join(' ')}</p></div>`).join('')||'<p>Chưa có chủ đề để tổng hợp.</p>'}${summary.topics.length>20?'<p class="note">Hiển thị 20 nhãn đầu tiên; xem bảng từng nhóm để đọc thêm.</p>':''}</details></section>`;
}
