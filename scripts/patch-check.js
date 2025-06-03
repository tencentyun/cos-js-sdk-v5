const fs = require('fs');
const path = require('path');
const exec = require('child_process').execSync;

const patchesDir = path.join(__dirname, '../patches');
const hasPatches = fs.existsSync(patchesDir);

if (hasPatches) {
  // 执行补丁
  console.log('npx patch-package');
  try {
    exec('npx patch-package', { stdio: 'inherit' });
    console.log('npx patch-package 补丁应用成功！');
  } catch (error) {
    console.log(error.message);
    if (error.message.includes('npx: command not found')) {
      exec('npm run patch-package', { stdio: 'inherit' });
      console.log('npm run patch-package 补丁应用成功！');
    }
  }
} else {
  console.log('无补丁应用');
}