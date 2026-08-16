/**
 * 打印服务器入口
 *
 * 该服务器提供 HTTP API 接口，接收来自 AstrBot 打印插件的请求
 * 并调用本地 CUPS 服务进行打印
 *
 * 适配宝塔面板:
 * - 支持环境变量配置端口和主机
 * - 支持 PM2 进程管理
 * - 优雅关闭处理
 *
 * API 端点:
 * - POST /api/print           - 提交打印任务
 * - GET  /api/printers        - 获取打印机列表
 * - GET  /api/health          - 健康检查
 * - GET  /api/jobs            - 获取所有任务
 * - GET  /api/job/:jobId      - 查询任务状态
 * - DELETE /api/job/:jobId    - 取消打印任务
 * - POST /api/duplex/prepare  - 准备双面打印
 * - POST /api/duplex/print-odd  - 打印奇数页
 * - POST /api/duplex/print-even - 打印偶数页
 * - DELETE /api/duplex/session/:sessionId - 清理会话
 */

import express from 'express';
import cors from 'cors';
import CUPSPrintService from './services/cups';
import PDFService from './services/pdf';
import { ResourceDownloader } from './services/resource-downloader';
import { createPrintRouter } from './routes/print';

const app = express();

const PORT = parseInt(process.env.PORT || process.env.PRINT_SERVER_PORT || '3000', 10);
const HOST = process.env.HOST || process.env.PRINT_SERVER_HOST || '0.0.0.0';
const TEMP_DIR = process.env.PRINT_TEMP_DIR || '/tmp/koishi-print';

const resourceDownloader = new ResourceDownloader(TEMP_DIR);
const cupsService = new CUPSPrintService(TEMP_DIR, resourceDownloader);
const pdfService = new PDFService(TEMP_DIR);

app.use(cors());

// JSON 解析 + 错误处理
app.use(express.json({ limit: '10mb' }));
app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({
      success: false,
      message: '请求体 JSON 格式错误',
      errorCode: 'INVALID_REQUEST'
    });
  }
  next(err);
});

app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// 请求日志
app.use((req, _res, next) => {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${req.method} ${req.path} - ${req.ip}`);
  next();
});

// 路由
const printRouter = createPrintRouter(cupsService, pdfService, TEMP_DIR);
app.use('/api', printRouter);

// 根路由
app.get('/', (_req, res) => {
  res.json({
    name: 'AstrBot Print Server',
    version: '1.0.0',
    description: '打印服务后端 API — 为 AstrBot 打印插件提供 CUPS 打印能力',
    endpoints: [
      'POST /api/print - 提交打印任务',
      'GET  /api/printers - 获取打印机列表',
      'GET  /api/health - 健康检查',
      'GET  /api/jobs - 获取所有任务',
      'GET  /api/job/:jobId - 查询任务状态',
      'DELETE /api/job/:jobId - 取消打印任务',
      'POST /api/duplex/prepare - 准备双面打印',
      'POST /api/duplex/print-odd - 打印奇数页',
      'POST /api/duplex/print-even - 打印偶数页',
      'DELETE /api/duplex/session/:sessionId - 清理会话'
    ]
  });
});

// 全局错误处理
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[Server] 未捕获的错误:', err);
  res.status(500).json({
    success: false,
    message: '服务器内部错误',
    error: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

// ============================================================
// 启动
// ============================================================

async function startServer() {
  try {
    console.log('========================================');
    console.log('    AstrBot Print Server v1.0.0');
    console.log('========================================');
    console.log(`[Server] 运行环境: ${process.env.NODE_ENV || 'development'}`);
    console.log(`[Server] 监听地址: ${HOST}:${PORT}`);
    console.log(`[Server] 临时目录: ${TEMP_DIR}`);

    console.log('[Server] 正在初始化临时目录...');
    await cupsService.ensureTempDir();
    await pdfService.ensureTempDir();
    console.log('[Server] 临时目录初始化完成');

    console.log('[Server] 正在检查打印机状态...');
    const printers = await cupsService.getPrinters();
    const defaultPrinter = await cupsService.getDefaultPrinter();

    console.log(`[Server] 发现 ${printers.length} 台打印机:`);
    printers.forEach(p => {
      const defaultTag = p.isDefault ? ' (默认)' : '';
      console.log(`  - ${p.name}: ${p.status}${defaultTag}`);
    });

    if (defaultPrinter) {
      console.log(`[Server] 默认打印机: ${defaultPrinter}`);
    } else {
      console.log('[Server] 警告: 未检测到默认打印机');
    }

    const server = app.listen(PORT, HOST, () => {
      console.log('========================================');
      console.log(`[Server] 打印服务已启动!`);
      console.log(`[Server] 本地访问: http://localhost:${PORT}`);
      console.log(`[Server] 外网访问: http://<服务器IP>:${PORT}`);
      console.log('========================================');

      if (process.send) {
        process.send('ready');
      }
    });

    // 优雅关闭
    process.on('SIGINT', () => {
      console.log('[Server] 收到 SIGINT 信号，正在关闭...');
      server.close(() => {
        console.log('[Server] 服务器已关闭');
        process.exit(0);
      });
    });

    process.on('SIGTERM', () => {
      console.log('[Server] 收到 SIGTERM 信号，正在关闭...');
      server.close(() => {
        console.log('[Server] 服务器已关闭');
        process.exit(0);
      });
    });

    process.on('uncaughtException', (error) => {
      console.error('[Server] 未捕获的异常:', error);
      server.close(() => {
        process.exit(1);
      });
    });

    process.on('unhandledRejection', (reason) => {
      console.error('[Server] 未处理的 Promise 拒绝:', reason);
    });

  } catch (error) {
    console.error('[Server] 启动失败:', error);
    process.exit(1);
  }
}

startServer();

export default app;
