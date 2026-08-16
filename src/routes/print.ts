/**
 * 打印路由模块
 *
 * 定义所有打印相关的 HTTP API 端点
 * 这些接口将被 AstrBot 打印插件调用
 */

import { Router, Request, Response } from 'express';
import CUPSPrintService, { PrintJobResult } from '../services/cups';
import PDFService, { DuplexPrintInfo } from '../services/pdf';
import * as fs from 'fs';
import * as path from 'path';

/**
 * 打印资源类型
 */
enum PrintResourceType {
  IMAGE = 'image',
  FILE = 'file'
}

/**
 * 错误代码
 */
enum PrintErrorCode {
  INVALID_REQUEST = 'INVALID_REQUEST',
  UNSUPPORTED_TYPE = 'UNSUPPORTED_TYPE',
  DOWNLOAD_FAILED = 'DOWNLOAD_FAILED',
  PRINTER_UNAVAILABLE = 'PRINTER_UNAVAILABLE',
  PRINT_FAILED = 'PRINT_FAILED',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
  FILE_TOO_LARGE = 'FILE_TOO_LARGE',
  UNSUPPORTED_FORMAT = 'UNSUPPORTED_FORMAT'
}

/**
 * 打印请求体接口
 */
interface PrintRequestBody {
  type: PrintResourceType;
  url: string;
  filename?: string;
  mimeType?: string;
  sender: {
    userId: string;
    nickname?: string;
    platform: string;
    guildId?: string;
    channelId?: string;
  };
  timestamp: number;
  options?: {
    printerName?: string;
    copies?: number;
    paperSize?: string;
    color?: boolean;
    orientation?: 'portrait' | 'landscape';
  };
}

/**
 * 安全校验 sessionId，防止路径遍历攻击。
 * 拒绝：空值、超长、含 / \ .. 的字符串。
 */
function sanitizeSessionId(raw: string): string | null {
  if (!raw || raw.length > 128) return null;
  if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) return null;
  return raw;
}

/**
 * 获取 duplex session 文件路径
 */
function duplexSessionPath(tempDir: string, sessionId: string): string {
  return path.join(tempDir, `duplex_${sessionId}.json`);
}

/**
 * 创建打印路由
 */
export function createPrintRouter(
  cupsService: CUPSPrintService,
  pdfService: PDFService,
  tempDir?: string
): Router {
  const router = Router();
  const workDir = tempDir || cupsService.getTempDir();

  // ============================================================
  // POST /api/print — 提交打印任务
  // ============================================================

  router.post('/print', async (req: Request, res: Response) => {
    try {
      const body: PrintRequestBody = req.body;

      console.log('[Print API] 收到打印请求:', {
        type: body.type,
        filename: body.filename,
        sender: body.sender?.nickname || body.sender?.userId
      });

      if (!body.url || typeof body.url !== 'string') {
        return res.json({
          success: false,
          message: '缺少资源 URL',
          errorCode: PrintErrorCode.INVALID_REQUEST
        });
      }

      if (!body.type || !Object.values(PrintResourceType).includes(body.type)) {
        return res.json({
          success: false,
          message: '无效的资源类型，必须是 image 或 file',
          errorCode: PrintErrorCode.UNSUPPORTED_TYPE
        });
      }

      // 图片类型放宽校验（允许无扩展名的 base64 data URI 图片）
      if (body.type === PrintResourceType.IMAGE) {
        const ext = body.filename ? path.extname(body.filename).toLowerCase() : '';
        const imageExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'];
        const imageMimeTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp'];

        const isImage = imageExts.includes(ext) || (body.mimeType && imageMimeTypes.includes(body.mimeType));

        if (!isImage) {
          console.log('[Print API] 图片类型未明确指定，根据 type=image 允许打印');
        }
      } else if (!cupsService.isSupportedFormat(body.mimeType, body.filename)) {
        return res.json({
          success: false,
          message: `不支持的文件格式: ${body.mimeType || body.filename}`,
          errorCode: PrintErrorCode.UNSUPPORTED_FORMAT
        });
      }

      // 构建安全的文件名
      let filenameSuffix = '';
      if (body.filename) {
        filenameSuffix = path.extname(body.filename).toLowerCase();
      } else if (body.mimeType) {
        const mimeToExt: Record<string, string> = {
          'image/jpeg': '.jpg',
          'image/png': '.png',
          'image/gif': '.gif',
          'image/webp': '.webp',
          'image/bmp': '.bmp'
        };
        filenameSuffix = mimeToExt[body.mimeType] || '';
      }

      const filename = body.filename || `print_${body.type}${filenameSuffix}_${Date.now()}`;

      const result: PrintJobResult = await cupsService.print(
        body.url,
        filename,
        body.mimeType,
        body.options
      );

      if (result.success) {
        console.log(`[Print API] 打印成功: ${result.jobId}`);
        return res.json({
          success: true,
          message: result.message,
          jobId: result.jobId
        });
      } else {
        console.error(`[Print API] 打印失败: ${result.error}`);
        return res.json({
          success: false,
          message: result.message,
          errorDetail: result.error,
          errorCode: PrintErrorCode.PRINT_FAILED
        });
      }
    } catch (error: any) {
      console.error('[Print API] 处理请求时发生错误:', error);
      return res.status(500).json({
        success: false,
        message: '服务器内部错误',
        errorCode: PrintErrorCode.INTERNAL_ERROR,
        errorDetail: error.message
      });
    }
  });

  // ============================================================
  // GET /api/printers — 获取可用打印机列表
  // ============================================================

  router.get('/printers', async (_req: Request, res: Response) => {
    try {
      const printers = await cupsService.getPrinters();
      const defaultPrinter = await cupsService.getDefaultPrinter();

      console.log(`[Print API] 查询到 ${printers.length} 台打印机`);

      return res.json({
        success: true,
        printers,
        defaultPrinter
      });
    } catch (error: any) {
      console.error('[Print API] 获取打印机列表失败:', error);
      return res.status(500).json({
        success: false,
        printers: [],
        message: error.message
      });
    }
  });

  // ============================================================
  // GET /api/health — 健康检查
  // ============================================================

  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      timestamp: Date.now(),
      service: 'print-server'
    });
  });

  // ============================================================
  // GET /api/jobs — 获取所有打印任务
  // ============================================================

  router.get('/jobs', async (_req: Request, res: Response) => {
    try {
      const jobs = await cupsService.getAllJobs();
      return res.json({
        success: true,
        jobs
      });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }
  });

  // ============================================================
  // GET /api/job/:jobId — 查询打印任务状态
  // ============================================================

  router.get('/job/:jobId', async (req: Request, res: Response) => {
    try {
      const { jobId } = req.params;
      const status = await cupsService.getJobStatus(jobId);

      if (status) {
        return res.json({
          success: true,
          jobId,
          status
        });
      } else {
        return res.json({
          success: false,
          message: '未找到该打印任务',
          jobId
        });
      }
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }
  });

  // ============================================================
  // DELETE /api/job/:jobId — 取消打印任务
  // ============================================================

  router.delete('/job/:jobId', async (req: Request, res: Response) => {
    try {
      const { jobId } = req.params;
      const cancelled = await cupsService.cancelJob(jobId);

      if (cancelled) {
        return res.json({
          success: true,
          message: `打印任务 ${jobId} 已取消`
        });
      } else {
        return res.json({
          success: false,
          message: '取消打印任务失败'
        });
      }
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }
  });

  // ============================================================
  // POST /api/duplex/prepare — 准备双面打印
  // ============================================================

  router.post('/duplex/prepare', async (req: Request, res: Response) => {
    try {
      const { url, filename, mimeType, sessionId } = req.body;

      console.log(`[Duplex API] 准备双面打印: ${filename}`);

      if (!url || !filename) {
        return res.json({
          success: false,
          message: '缺少URL或文件名'
        });
      }

      // 校验 sessionId
      if (!sessionId || typeof sessionId !== 'string') {
        return res.json({
          success: false,
          message: '缺少有效的 sessionId'
        });
      }
      const safeSessionId = sanitizeSessionId(sessionId);
      if (!safeSessionId) {
        return res.json({
          success: false,
          message: 'sessionId 格式无效'
        });
      }

      const ext = filename.toLowerCase().split('.').pop() || '';
      const isPdf = ext === 'pdf' || mimeType === 'application/pdf';
      const isOffice = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext) ||
                       mimeType?.includes('officedocument') ||
                       mimeType?.includes('msword') ||
                       mimeType?.includes('ms-excel') ||
                       mimeType?.includes('ms-powerpoint');

      if (!isPdf && !isOffice) {
        return res.json({
          success: false,
          message: '双面打印仅支持 PDF 和 Office 文档'
        });
      }

      let tempPath = await cupsService.downloadFile(url, filename);

      if (isOffice) {
        console.log(`[Duplex API] 检测到 Office 文档，转换为 PDF`);
        try {
          const convertedPath = await cupsService.convertOfficeToPdf(tempPath);
          await fs.promises.unlink(tempPath).catch(() => {});
          tempPath = convertedPath;
          console.log(`[Duplex API] 转换完成: ${tempPath}`);
        } catch (convertError: any) {
          await fs.promises.unlink(tempPath).catch(() => {});
          return res.json({
            success: false,
            message: 'Office 文档转换失败',
            errorDetail: convertError.message
          });
        }
      }

      const pageCount = await pdfService.getPageCount(tempPath);

      console.log(`[Duplex API] 页数: ${pageCount}`);

      if (pageCount <= 1) {
        // Office 已转 PDF，用 .pdf 扩展名避免 printFile 二次转换
        const printFilename = isOffice
          ? filename.replace(/\.(doc|docx|xls|xlsx|ppt|pptx)$/i, '.pdf')
          : filename;
        const result = await cupsService.printFile(tempPath, printFilename, {});
        await fs.promises.unlink(tempPath).catch(() => {});

        return res.json({
          success: true,
          singlePage: true,
          message: '单页文档，已直接打印',
          jobId: result.jobId
        });
      }

      const duplexInfo = await pdfService.splitOddEven(tempPath, filename);
      await fs.promises.unlink(tempPath).catch(() => {});

      if (!duplexInfo) {
        return res.json({
          success: false,
          message: '分离奇偶页失败'
        });
      }

      // 确保工作目录存在
      await fs.promises.mkdir(workDir, { recursive: true }).catch(() => {});

      const sessionFile = duplexSessionPath(workDir, safeSessionId);
      const sessionData = {
        ...duplexInfo,
        filename,
        createdAt: Date.now()
      };
      await fs.promises.writeFile(sessionFile, JSON.stringify(sessionData, null, 2));

      return res.json({
        success: true,
        singlePage: false,
        totalPages: duplexInfo.totalPages,
        isOdd: duplexInfo.isOdd,
        message: `文档共${duplexInfo.totalPages}页，已准备好双面打印`,
        oddPagesPath: duplexInfo.oddPagesPath,
        evenPagesPath: duplexInfo.evenPagesPath
      });
    } catch (error: any) {
      console.error('[Duplex API] 准备失败:', error);
      return res.json({
        success: false,
        message: '准备双面打印失败',
        errorDetail: error.message
      });
    }
  });

  // ============================================================
  // POST /api/duplex/print-odd — 打印奇数页
  // ============================================================

  router.post('/duplex/print-odd', async (req: Request, res: Response) => {
    try {
      const { sessionId, printerName } = req.body;

      console.log(`[Duplex API] 打印奇数页, sessionId: ${sessionId}`);

      const safeSessionId = sanitizeSessionId(sessionId);
      if (!safeSessionId) {
        return res.json({
          success: false,
          message: 'sessionId 格式无效'
        });
      }

      const sessionFile = duplexSessionPath(workDir, safeSessionId);
      if (!fs.existsSync(sessionFile)) {
        return res.json({
          success: false,
          message: '会话不存在或已过期，请重新发送文件'
        });
      }

      const sessionData = JSON.parse(await fs.promises.readFile(sessionFile, 'utf-8'));

      const result = await cupsService.printFile(
        sessionData.oddPagesPath,
        `${sessionData.filename}_奇数页`,
        { printerName }
      );

      return res.json({
        success: result.success,
        message: result.success ? '奇数页已打印，请将纸张翻面后发送"继续打印"' : result.message,
        jobId: result.jobId,
        totalPages: sessionData.totalPages,
        isOdd: sessionData.isOdd,
        errorDetail: result.error
      });
    } catch (error: any) {
      console.error('[Duplex API] 打印奇数页失败:', error);
      return res.json({
        success: false,
        message: '打印奇数页失败',
        errorDetail: error.message
      });
    }
  });

  // ============================================================
  // POST /api/duplex/print-even — 打印偶数页
  // ============================================================

  router.post('/duplex/print-even', async (req: Request, res: Response) => {
    try {
      const { sessionId, printerName } = req.body;

      console.log(`[Duplex API] 打印偶数页, sessionId: ${sessionId}`);

      const safeSessionId = sanitizeSessionId(sessionId);
      if (!safeSessionId) {
        return res.json({
          success: false,
          message: 'sessionId 格式无效'
        });
      }

      const sessionFile = duplexSessionPath(workDir, safeSessionId);
      if (!fs.existsSync(sessionFile)) {
        return res.json({
          success: false,
          message: '会话不存在或已过期，请重新发送文件'
        });
      }

      const sessionData = JSON.parse(await fs.promises.readFile(sessionFile, 'utf-8'));

      let evenPath = sessionData.evenPagesPath;
      const tempFiles: string[] = [];

      // 偶数页逆序（翻面后顺序正确）
      const reversedPath = await pdfService.reversePages(evenPath);
      tempFiles.push(reversedPath);
      evenPath = reversedPath;

      // 奇数页文档需要先打一张空白页占位
      if (sessionData.isOdd) {
        console.log('[Duplex API] 奇数页数，添加空白页');
        const blankPath = await pdfService.createBlankPage();
        tempFiles.push(blankPath);

        await cupsService.printFile(blankPath, '空白页', { printerName });
      }

      // 偶数页旋转 180°（翻面后方向正确）
      const rotatedPath = await pdfService.rotatePages(evenPath, 180);
      tempFiles.push(rotatedPath);

      const result = await cupsService.printFile(
        rotatedPath,
        `${sessionData.filename}_偶数页`,
        { printerName }
      );

      // 清理临时文件
      for (const file of tempFiles) {
        try {
          if (file !== sessionData.evenPagesPath) {
            await fs.promises.unlink(file);
          }
        } catch {}
      }

      // 清理 session 及原始奇偶页文件
      try {
        await fs.promises.unlink(sessionData.oddPagesPath);
        await fs.promises.unlink(sessionData.evenPagesPath);
        await fs.promises.unlink(sessionFile);
      } catch {}

      return res.json({
        success: result.success,
        message: result.success ? '双面打印完成！' : result.message,
        jobId: result.jobId,
        errorDetail: result.error
      });
    } catch (error: any) {
      console.error('[Duplex API] 打印偶数页失败:', error);
      return res.json({
        success: false,
        message: '打印偶数页失败',
        errorDetail: error.message
      });
    }
  });

  // ============================================================
  // DELETE /api/duplex/session/:sessionId — 清理双面打印会话
  // ============================================================

  router.delete('/duplex/session/:sessionId', async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;
      const safeSessionId = sanitizeSessionId(sessionId);

      if (!safeSessionId) {
        return res.json({
          success: false,
          message: 'sessionId 格式无效'
        });
      }

      const sessionFile = duplexSessionPath(workDir, safeSessionId);

      if (fs.existsSync(sessionFile)) {
        const sessionData = JSON.parse(await fs.promises.readFile(sessionFile, 'utf-8'));

        try {
          if (sessionData.oddPagesPath) await fs.promises.unlink(sessionData.oddPagesPath);
          if (sessionData.evenPagesPath) await fs.promises.unlink(sessionData.evenPagesPath);
        } catch {}

        await fs.promises.unlink(sessionFile);
      }

      return res.json({
        success: true,
        message: '会话已清理'
      });
    } catch (error: any) {
      return res.json({
        success: false,
        message: error.message
      });
    }
  });

  return router;
}

export default createPrintRouter;
