export function makeForm(draft, group) {
  const text=draft.solapi[group];
  const byNumber=new Map();
  const fail=error=>({text,error,rows:[]});
  if(draft.stale)return fail('변경된 일정을 반영해 문구를 저장하세요.');
  if(!text.includes('#{이름}')||/[{}]/.test(text.replaceAll('#{이름}','')))return fail('문구에 {이름}을 넣고 다른 미해결 변수를 확인하세요.');
  for(const r of draft.rows){
    if(!r.eligible||r.recipient!==group||!/^01[016789]\d{7,8}$/.test(r.phone))continue;
    const name=r.name.trim();
    if(!name||/^[=+@-]|[\x00-\x1f{}]/.test(name))return fail('명단에 사용할 수 없는 이름이 있습니다. 참여자 관리에서 수정하세요.');
    if(!byNumber.has(r.phone))byNumber.set(r.phone,new Set());
    byNumber.get(r.phone).add(name);
  }
  const rows=[];
  for(const [number,names] of byNumber){
    if(group!=='guardian'&&names.size>1)return fail('다른 참여자가 같은 번호를 사용합니다. 명단을 확인하세요.');
    rows.push([number,[...names].join('·')]);
  }
  return rows.length?{text,rows}:fail('동의와 연락처가 확인된 대상자가 없습니다.');
}

// Minimal uncompressed XLSX. All cells are inline strings, never formulas.
const encoder=new TextEncoder();
function zip(files){
  const parts=[],directory=[];
  let offset=0;
  function header(size,...fields){
    const v=new DataView(new ArrayBuffer(size));
    for(const [at,n,width=4] of fields) {
      if(width===2)v.setUint16(at,n,true);else v.setUint32(at,n,true);
    }
    return new Uint8Array(v.buffer);
  }
  for(const [path,xml] of Object.entries(files)){
    const name=encoder.encode(path),data=encoder.encode(xml);
    let crc=-1;
    for(const b of data){
      crc^=b;
      for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
    }
    crc=~crc;
    const local=header(30,[0,0x04034b50],[4,20,2],[12,33,2],[14,crc],[18,data.length],[22,data.length],[26,name.length,2]);
    const central=header(46,[0,0x02014b50],[4,20,2],[42,offset]);
    central.set(local.subarray(4),6);
    directory.push(central,name);
    parts.push(local,name,data);
    offset+=local.length+name.length+data.length;
  }
  const count=directory.length/2,size=directory.reduce((n,d)=>n+d.length,0);
  const bytes=new Uint8Array(offset+size+22);
  let pos=0;
  for(const part of [...parts,...directory,header(22,[0,0x06054b50],[8,count,2],[10,count,2],[12,size],[16,offset])]){
    bytes.set(part,pos);pos+=part.length;
  }
  return bytes;
}
export function workbook(rows){
  const ns='http://schemas.openxmlformats.org/';
  const rel=ns+'officeDocument/2006/relationships';
  const main=ns+'spreadsheetml/2006/main';
  const type='application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const link=(name,target)=>`<Relationships xmlns="${ns}package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${name}" Target="${target}"/></Relationships>`;
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const body=rows.map((row,i)=>`<row r="${i+1}">${row.map((v,j)=>`<c r="${'AB'[j]}${i+1}" t="inlineStr"><is><t>${escape(v)}</t></is></c>`).join('')}</row>`).join('');
  return zip({
    '[Content_Types].xml':`<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}worksheet+xml"/></Types>`,
    '_rels/.rels':link('officeDocument','xl/workbook.xml'),
    'xl/workbook.xml':`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="수신자" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':link('worksheet','worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml':`<worksheet xmlns="${main}"><dimension ref="A1:B${rows.length}"/><cols><col min="1" max="2" width="22" customWidth="1"/></cols><sheetData>${body}</sheetData></worksheet>`
  });
}
