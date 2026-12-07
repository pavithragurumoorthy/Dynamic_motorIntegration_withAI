import ExcelJS from 'exceljs';

const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet('Motor');
ws.columns = [
  { header: 'RegNo', key: 'regno', width: 16 },
  { header: 'Vehicle_category',key: 'vehiclecategory', width: 20 },
  { header: 'ClaimFiled', key: 'claimfiled', width: 20 },
  { header: 'OwnerName', key: 'name', width: 22 },
  { header: 'Mobile', key: 'mobile', width: 14 },
  { header: 'Email', key: 'email', width: 28 },
  { header: 'Landmark', key: 'landmark', width: 30 },
];
ws.addRow({ regno: 'TN39AU7818', name: 'Priya', mobile: '9874651323', email: 'priya@example.com', landmark: 'Pudukkottai, Tamil Nadu' });
await wb.xlsx.writeFile('data/Working Registration Numbers.xlsx');
console.log('created data/Working Registration Numbers.xlsx');