/**
 * 打印服务测试脚本
 * 
 * 用于测试后端 API 是否正常工作
 * 运行方式: npx ts-node test-server.ts
 */

import axios from 'axios';

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:3000';

interface TestResult {
  name: string;
  success: boolean;
  message: string;
  duration?: number;
}

async function runTests(): Promise<void> {
  console.log('========================================');
  console.log('       打印服务 API 测试');
  console.log('========================================\n');
  console.log(`服务地址: ${SERVER_URL}\n`);

  const results: TestResult[] = [];

  console.log('测试 1: 健康检查 (GET /api/health)');
  try {
    const start = Date.now();
    const response = await axios.get(`${SERVER_URL}/api/health`, { timeout: 5000 });
    results.push({
      name: '健康检查',
      success: response.status === 200,
      message: `状态: ${response.data.status}`,
      duration: Date.now() - start
    });
  } catch (error: any) {
    results.push({
      name: '健康检查',
      success: false,
      message: error.message || '连接失败'
    });
  }

  console.log('测试 2: 获取打印机列表 (GET /api/printers)');
  try {
    const start = Date.now();
    const response = await axios.get(`${SERVER_URL}/api/printers`, { timeout: 5000 });
    const printerCount = response.data.printers?.length || 0;
    results.push({
      name: '打印机列表',
      success: response.data.success,
      message: `发现 ${printerCount} 台打印机`,
      duration: Date.now() - start
    });
    
    if (printerCount > 0) {
      console.log('\n  打印机列表:');
      response.data.printers.forEach((p: any) => {
        const defaultTag = p.isDefault ? ' [默认]' : '';
        console.log(`    - ${p.name}${defaultTag}: ${p.status}`);
      });
    }
  } catch (error: any) {
    results.push({
      name: '打印机列表',
      success: false,
      message: error.message || '请求失败'
    });
  }

  console.log('\n测试 3: 提交打印任务 (POST /api/print)');
  try {
    const start = Date.now();
    
    const testImageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    
    const response = await axios.post(`${SERVER_URL}/api/print`, {
      type: 'image',
      url: testImageUrl,
      filename: 'test-image.png',
      mimeType: 'image/png',
      sender: {
        userId: 'test-user',
        nickname: '测试用户',
        platform: 'test'
      },
      timestamp: Date.now(),
      options: {
        copies: 1
      }
    }, { timeout: 30000 });

    results.push({
      name: '打印任务',
      success: response.data.success,
      message: response.data.message,
      duration: Date.now() - start
    });
    
    if (response.data.jobId) {
      console.log(`  任务ID: ${response.data.jobId}`);
    }
  } catch (error: any) {
    results.push({
      name: '打印任务',
      success: false,
      message: error.response?.data?.message || error.message
    });
  }

  console.log('\n========================================');
  console.log('           测试结果汇总');
  console.log('========================================\n');
  
  let passed = 0;
  let failed = 0;
  
  results.forEach((result, index) => {
    const status = result.success ? '✅ 通过' : '❌ 失败';
    const duration = result.duration ? ` (${result.duration}ms)` : '';
    console.log(`${index + 1}. ${result.name}: ${status}${duration}`);
    console.log(`   消息: ${result.message}\n`);
    
    if (result.success) passed++;
    else failed++;
  });

  console.log(`总计: ${passed} 通过, ${failed} 失败\n`);
}

runTests().catch(console.error);
