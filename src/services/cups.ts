/**
 * CUPS 打印服务模块
 *
 * 该模块封装了与 Linux CUPS (Common UNIX Printing System) 的交互逻辑
 * 通过执行 lp/lpstat 命令来管理打印任务
 *
 * 支持 Office 文档自动转换为 PDF 后打印
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import { ResourceDownloader } from './resource-downloader';

const execAsync = promisify(exec);
const unlinkAsync = promisify(fs.unlink);
const mkdirAsync = promisify(fs.mkdir);

export interface PrinterInfo {
  name: string;
  isAvailable: boolean;
  status: string;
  isDefault: boolean;
}

export interface PrintJobResult {
  success: boolean;
  jobId?: string;
  message: string;
  error?: string;
}

export class CUPSPrintService {
  private tempDir: string;
  private resourceDownloader: ResourceDownloader;

  private static readonly SUPPORTED_IMAGE_FORMATS = [
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp'
  ];

  private static readonly SUPPORTED_DOCUMENT_FORMATS = [
    'application/pdf',
    'text/plain'
  ];

  private static readonly OFFICE_FORMATS = [
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ];

  private static readonly OFFICE_EXTENSIONS = ['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'];

  constructor(tempDir: string = '/tmp/koishi-print', resourceDownloader?: ResourceDownloader) {
    this.tempDir = tempDir;
    this.resourceDownloader = resourceDownloader || new ResourceDownloader(tempDir);
  }

  async ensureTempDir(): Promise<void> {
    try {
      await mkdirAsync(this.tempDir, { recursive: true });
      console.log(`[CUPS] 临时目录已就绪: ${this.tempDir}`);
    } catch (error) {
      console.error('[CUPS] 创建临时目录失败:', error);
      throw new Error(`无法创建临时目录 ${this.tempDir}: ${(error as Error).message}`);
    }
  }

  /** 获取临时目录路径（供 print 路由使用） */
  getTempDir(): string {
    return this.tempDir;
  }

  // ============================================================
  // 打印机查询
  // ============================================================

  async getPrinters(): Promise<PrinterInfo[]> {
    try {
      const { stdout } = await execAsync('lpstat -p -d');
      console.log('[CUPS] lpstat 输出:', stdout);
      const printers = this.parsePrinterList(stdout);
      console.log('[CUPS] 解析到的打印机:', JSON.stringify(printers));
      return printers;
    } catch (error) {
      console.error('[CUPS] 获取打印机列表失败:', error);
      return [];
    }
  }

  async getDefaultPrinter(): Promise<string | null> {
    try {
      const { stdout } = await execAsync('lpstat -d');
      const match = stdout.match(/系统默认目标：\s*(\S+)|system default destination:\s*(\S+)/i);
      if (match) {
        return match[1] || match[2];
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * 解析 lpstat 输出为打印机列表。
   *
   * 匹配优先级（从高到低）：
   * 1. 英文格式: printer NAME is STATUS
   * 2. 中文格式: 打印机 NAME 目前状态
   * 3. 短格式:  printer NAME status (无 "is" 关键字)
   */
  private parsePrinterList(output: string): PrinterInfo[] {
    const printers: PrinterInfo[] = [];
    const lines = output.split('\n');

    // 一次性提取默认打印机
    const defaultMatch = output.match(
      /system default destination:\s*(\S+)|系统默认目标[：:]\s*(\S+)/i
    );
    const defaultPrinter = defaultMatch ? (defaultMatch[1] || defaultMatch[2]) : '';

    for (const line of lines) {
      const trimmedLine = line.trim();
      if (!trimmedLine) continue;

      // 优先级 1: "printer NAME is STATUS" (英文完整格式)
      const englishMatch = trimmedLine.match(/^printer\s+(\S+)\s+is\s+(\w+)/i);
      if (englishMatch) {
        printers.push(this.buildPrinterInfo(englishMatch[1], englishMatch[2], defaultPrinter));
        continue;
      }

      // 优先级 2: "打印机 NAME 目前状态" (中文格式)
      const chineseMatch = trimmedLine.match(/^打印机\s+(\S+)\s+目前(空闲|打印中|已禁用|已停止)/);
      if (chineseMatch) {
        printers.push(this.buildPrinterInfo(chineseMatch[1], chineseMatch[2], defaultPrinter));
        continue;
      }

      // 优先级 3: "printer NAME status" (短格式，无 "is")
      const shortMatch = trimmedLine.match(/^printer\s+(\S+)\s+(idle|printing|disabled|enabled|stopped)/i);
      if (shortMatch) {
        printers.push(this.buildPrinterInfo(shortMatch[1], shortMatch[2], defaultPrinter));
      }
    }

    return printers;
  }

  private buildPrinterInfo(name: string, statusRaw: string, defaultPrinter: string): PrinterInfo {
    const statusLower = statusRaw.toLowerCase();
    const isChinese = /[一-鿿]/.test(statusRaw);

    let isAvailable: boolean;
    let displayStatus: string;

    if (isChinese) {
      isAvailable = statusRaw === '空闲' || statusRaw === '打印中';
      displayStatus = statusRaw;
    } else {
      isAvailable = statusLower === 'idle' || statusLower === 'printing';
      displayStatus = this.translateStatus(statusLower);
    }

    return {
      name,
      isAvailable,
      status: displayStatus,
      isDefault: name === defaultPrinter
    };
  }

  private translateStatus(status: string): string {
    const statusMap: Record<string, string> = {
      'idle': '空闲',
      'printing': '打印中',
      'disabled': '已禁用',
      'enabled': '已启用',
      'stopped': '已停止'
    };
    return statusMap[status] || status;
  }

  // ============================================================
  // 文件类型判断
  // ============================================================

  isSupportedFormat(mimeType: string | undefined, filename: string | undefined): boolean {
    if (mimeType) {
      if (CUPSPrintService.SUPPORTED_IMAGE_FORMATS.includes(mimeType)) return true;
      if (CUPSPrintService.SUPPORTED_DOCUMENT_FORMATS.includes(mimeType)) return true;
      if (CUPSPrintService.OFFICE_FORMATS.includes(mimeType)) return true;
    }

    if (filename) {
      const ext = path.extname(filename).toLowerCase();
      const supportedExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.pdf', '.txt', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'];
      return supportedExts.includes(ext);
    }

    return false;
  }

  private isOfficeDocument(mimeType: string | undefined, filename: string | undefined): boolean {
    if (mimeType && CUPSPrintService.OFFICE_FORMATS.includes(mimeType)) {
      return true;
    }
    if (filename) {
      const ext = path.extname(filename).toLowerCase();
      return CUPSPrintService.OFFICE_EXTENSIONS.includes(ext);
    }
    return false;
  }

  // ============================================================
  // LibreOffice Office → PDF 转换
  // ============================================================

  private async checkLibreOffice(): Promise<boolean> {
    try {
      await execAsync('which soffice');
      return true;
    } catch {
      try {
        await execAsync('which libreoffice');
        return true;
      } catch {
        return false;
      }
    }
  }

  private async cleanLibreOfficeLock(): Promise<void> {
    try {
      await execAsync(`pkill -f soffice 2>/dev/null || true`);
      await execAsync(`pkill -f oosplash 2>/dev/null || true`);
      await execAsync(`pkill -f libreoffice 2>/dev/null || true`);

      await new Promise(resolve => setTimeout(resolve, 300));

      const homeDir = process.env.HOME || '/root';
      const lockDir = `${homeDir}/.config/libreoffice/4`;

      await execAsync(`rm -rf ${lockDir}/.~lock.* 2>/dev/null || true`);
      await execAsync(`rm -rf /tmp/.~lock.* 2>/dev/null || true`);
      await execAsync(`rm -rf /tmp/OSL_PIPE_* 2>/dev/null || true`);

      console.log('[CUPS] 已清理 LibreOffice 残留进程和锁文件');
    } catch (e) {
      console.log('[CUPS] 清理 LibreOffice 锁文件时出错（可忽略）:', e);
    }
  }

  async convertOfficeToPdf(inputPath: string): Promise<string> {
    const hasLibreOffice = await this.checkLibreOffice();

    if (!hasLibreOffice) {
      throw new Error('服务器未安装 LibreOffice，无法打印 Office 文档。请运行: apt install libreoffice');
    }

    await this.cleanLibreOfficeLock();

    const outputDir = path.dirname(inputPath);
    const ext = path.extname(inputPath);
    const safeBasename = `office_${Date.now()}_${Math.random().toString(36).substring(7)}`;
    const safeInputPath = path.join(outputDir, `${safeBasename}${ext}`);

    console.log(`[CUPS] 原始文件路径: ${inputPath}`);
    console.log(`[CUPS] 文件扩展名: ${ext}`);
    console.log(`[CUPS] 安全文件名: ${safeInputPath}`);

    try {
      await fs.promises.copyFile(inputPath, safeInputPath);
      console.log(`[CUPS] 复制成功: ${inputPath} -> ${safeInputPath}`);
    } catch (copyError: any) {
      console.log(`[CUPS] 复制失败: ${copyError.message}`);
      throw new Error(`文件复制失败: ${copyError.message}`);
    }

    console.log(`[CUPS] 实际输入路径: ${safeInputPath}`);

    // 检测 LibreOffice 命令
    let officeCommand = 'soffice';
    try {
      await execAsync('which soffice');
      console.log(`[CUPS] 找到 soffice 命令`);
    } catch {
      try {
        await execAsync('which libreoffice');
        officeCommand = 'libreoffice';
        console.log(`[CUPS] 找到 libreoffice 命令`);
      } catch {
        officeCommand = 'libreoffice';
        console.log(`[CUPS] 使用默认 libreoffice 命令`);
      }
    }

    console.log(`[CUPS] 转换前目录内容: ${fs.readdirSync(outputDir).join(', ')}`);

    const userProfileDir = `/tmp/libreoffice_profile_${Date.now()}`;
    const userInstallationPath = `file://${userProfileDir}`;
    const absoluteInputPath = path.resolve(safeInputPath);
    const absoluteOutputDir = path.resolve(outputDir);

    const command = `${officeCommand} --headless --norestore --nologo --nodefault --nofirststartwizard "-env:UserInstallation=${userInstallationPath}" --convert-to pdf --outdir "${absoluteOutputDir}" "${absoluteInputPath}"`;

    console.log(`[CUPS] 执行命令: ${command}`);
    console.log(`[CUPS] 绝对路径输入: ${absoluteInputPath}`);
    console.log(`[CUPS] 绝对路径输出: ${absoluteOutputDir}`);

    try {
      const { stdout, stderr } = await execAsync(command, {
        timeout: 120000,
        env: { ...process.env, HOME: '/tmp', SAL_USE_VCLPLUGIN: '0' }
      });
      console.log(`[CUPS] LibreOffice stdout: ${stdout}`);
      if (stderr) {
        console.log(`[CUPS] LibreOffice stderr: ${stderr}`);
      }

      console.log(`[CUPS] 转换后目录内容: ${fs.readdirSync(outputDir).join(', ')}`);

      const expectedPdfPath = path.join(outputDir, `${safeBasename}.pdf`);

      let pdfPath: string | null = null;

      if (fs.existsSync(expectedPdfPath)) {
        pdfPath = expectedPdfPath;
        console.log(`[CUPS] 找到 PDF: ${pdfPath}`);
      } else {
        const files = fs.readdirSync(outputDir);
        const recentPdfs = files
          .filter(f => f.endsWith('.pdf') && f.startsWith('office_'))
          .sort()
          .reverse();
        console.log(`[CUPS] 目录中的 Office PDF 文件: ${recentPdfs.join(', ')}`);

        if (recentPdfs.length > 0) {
          pdfPath = path.join(outputDir, recentPdfs[0]);
          console.log(`[CUPS] 使用最近的 PDF: ${pdfPath}`);
        }
      }

      // 清理 LibreOffice 临时文件
      try {
        await execAsync(`rm -rf ${userProfileDir} 2>/dev/null || true`);
        await execAsync(`rm -f "${safeInputPath}" 2>/dev/null || true`);
      } catch (e) {
        console.log('[CUPS] 清理临时文件失败（可忽略）');
      }

      if (pdfPath) {
        const stats = fs.statSync(pdfPath);
        console.log(`[CUPS] PDF 文件大小: ${stats.size} bytes`);
        return pdfPath;
      } else {
        console.error(`[CUPS] PDF 未生成！目录: ${outputDir}`);
        console.error(`[CUPS] 目录内容: ${fs.readdirSync(outputDir).join(', ')}`);
        throw new Error('PDF 文件未生成，请检查 LibreOffice 是否正常工作');
      }
    } catch (error: any) {
      console.error('[CUPS] Office 转换失败:', error.message);
      console.error('[CUPS] 错误堆栈:', error.stack);

      try {
        await execAsync(`rm -rf ${userProfileDir} 2>/dev/null || true`);
        await execAsync(`rm -f "${safeInputPath}" 2>/dev/null || true`);
      } catch (e) {}

      throw new Error(`Office 文档转换失败: ${error.message}`);
    }
  }

  // ============================================================
  // 资源下载
  // ============================================================

  async downloadFile(url: string, filename: string): Promise<string> {
    return this.resourceDownloader.download(url, filename);
  }

  // ============================================================
  // Shell 参数安全转义
  // ============================================================

  /**
   * 为 lp 命令参数进行安全转义。
   * 仅允许字母、数字、中文、下划线、连字符、点号，其余字符移除。
   */
  private sanitizeShellArg(value: string): string {
    return value.replace(/[^a-zA-Z0-9一-鿿_\-.]/g, '');
  }

  // ============================================================
  // lp 选项构建（消除 print/printFile 重复）
  // ============================================================

  private buildLpOptions(options: {
    printerName?: string;
    copies?: number;
    paperSize?: string;
    color?: boolean;
    orientation?: 'portrait' | 'landscape';
  }): string[] {
    const lpOptions: string[] = [];

    if (options.printerName) {
      lpOptions.push(`-d ${this.sanitizeShellArg(options.printerName)}`);
    }

    if (options.copies && options.copies > 1) {
      const copies = Math.min(Math.max(options.copies, 1), 999);
      lpOptions.push(`-n ${copies}`);
    }

    if (options.paperSize) {
      lpOptions.push(`-o media=${this.sanitizeShellArg(options.paperSize)}`);
    }

    if (options.color === false) {
      lpOptions.push('-o ColorModel=Gray');
    }

    if (options.orientation === 'landscape') {
      lpOptions.push('-o landscape');
    }

    return lpOptions;
  }

  // ============================================================
  // 打印任务执行（消除 print/printFile 重复）
  // ============================================================

  private async executePrint(filePath: string, options: {
    printerName?: string;
    copies?: number;
    paperSize?: string;
    color?: boolean;
    orientation?: 'portrait' | 'landscape';
  }): Promise<PrintJobResult> {
    const lpOptions = this.buildLpOptions(options);
    const command = `lp ${lpOptions.join(' ')} "${filePath}"`;
    console.log(`[CUPS] 执行打印命令: ${command}`);

    try {
      const { stdout, stderr } = await execAsync(command);

      // lp 命令的 stderr 可能包含警告信息（非错误），只有 exit code ≠ 0 才算失败
      // execAsync 在非零退出码时会 throw，所以到这里就是成功
      if (stderr) {
        console.log(`[CUPS] lp stderr (info/warning): ${stderr}`);
      }

      const jobIdMatch = stdout.match(/request id is\s+(\S+)/i) || stdout.match(/请求 ID 为\s+(\S+)/i);
      const jobId = jobIdMatch ? jobIdMatch[1] : undefined;

      if (!jobId) {
        console.error('[CUPS] 未获取到任务ID, stdout:', stdout);
        return {
          success: false,
          message: '打印任务提交失败',
          error: `lp输出: ${stdout || '(空)'}`
        };
      }

      console.log(`[CUPS] 打印任务已提交: ${jobId}`);

      return {
        success: true,
        jobId,
        message: `打印任务已提交，任务ID: ${jobId}`
      };
    } catch (lpError: any) {
      console.error('[CUPS] lp命令执行失败:', lpError);
      return {
        success: false,
        message: '打印命令执行失败',
        error: lpError.stderr || lpError.message || '无法执行打印命令'
      };
    }
  }

  // ============================================================
  // 公开 API：print（下载 + 打印）
  // ============================================================

  async print(
    resourceUrl: string,
    filename: string,
    mimeType?: string,
    options: {
      printerName?: string;
      copies?: number;
      paperSize?: string;
      color?: boolean;
      orientation?: 'portrait' | 'landscape';
    } = {}
  ): Promise<PrintJobResult> {
    let tempFilePath: string | null = null;
    let convertedPdfPath: string | null = null;
    let fileToPrint: string;

    try {
      console.log(`[CUPS] 开始下载资源: ${filename}`);
      console.log(`[CUPS] 资源URL: ${resourceUrl.substring(0, 100)}...`);

      try {
        fileToPrint = await this.resourceDownloader.download(resourceUrl, filename);
        tempFilePath = fileToPrint;
        console.log(`[CUPS] 资源已保存到: ${tempFilePath}`);
      } catch (downloadError: any) {
        console.error('[CUPS] 下载资源失败:', downloadError);
        return {
          success: false,
          message: '下载文件失败',
          error: downloadError.message || '无法下载资源，请检查URL是否有效'
        };
      }

      // Office 文档 → PDF 转换
      if (this.isOfficeDocument(mimeType, filename)) {
        console.log(`[CUPS] 检测到 Office 文档，尝试转换为 PDF`);
        try {
          convertedPdfPath = await this.convertOfficeToPdf(fileToPrint);
          fileToPrint = convertedPdfPath;
          console.log(`[CUPS] 将打印转换后的 PDF: ${fileToPrint}`);
        } catch (convertError: any) {
          console.error('[CUPS] Office 转换失败:', convertError);
          return {
            success: false,
            message: 'Office 文档转换失败',
            error: convertError.message
          };
        }
      }

      return await this.executePrint(fileToPrint, options);
    } catch (error: any) {
      console.error('[CUPS] 打印失败:', error);
      return {
        success: false,
        message: '打印失败',
        error: error.message || String(error)
      };
    } finally {
      // 清理临时文件（convertedPdfPath 由 convertOfficeToPdf 内部负责清理其原始输入
      // 我们只清理自己下载/转换的文件）
      if (tempFilePath) {
        try {
          await unlinkAsync(tempFilePath);
          console.log(`[CUPS] 已清理临时文件: ${tempFilePath}`);
        } catch {
          // 忽略清理失败
        }
      }
      if (convertedPdfPath && convertedPdfPath !== tempFilePath) {
        try {
          await unlinkAsync(convertedPdfPath);
          console.log(`[CUPS] 已清理转换的PDF文件: ${convertedPdfPath}`);
        } catch {
          // 忽略清理失败
        }
      }
    }
  }

  // ============================================================
  // 公开 API：printFile（直接打印本地文件，不下载）
  // ============================================================

  async printFile(
    filePath: string,
    filename: string,
    options: {
      printerName?: string;
      copies?: number;
      paperSize?: string;
      color?: boolean;
      orientation?: 'portrait' | 'landscape';
    } = {}
  ): Promise<PrintJobResult> {
    let convertedPdfPath: string | null = null;

    try {
      console.log(`[CUPS] 打印本地文件: ${filePath}`);

      if (!fs.existsSync(filePath)) {
        return {
          success: false,
          message: '文件不存在',
          error: `文件路径: ${filePath}`
        };
      }

      let fileToPrint = filePath;

      // 用实际文件路径的扩展名判断，而非原始文件名
      // duplex 等路径可能已经把 .docx 转成了 .pdf
      const actualExt = path.extname(filePath).toLowerCase();
      if (CUPSPrintService.OFFICE_EXTENSIONS.includes(actualExt)) {
        console.log(`[CUPS] 检测到 Office 文档，尝试转换为 PDF`);
        try {
          convertedPdfPath = await this.convertOfficeToPdf(filePath);
          fileToPrint = convertedPdfPath;
          console.log(`[CUPS] 将打印转换后的 PDF: ${fileToPrint}`);
        } catch (convertError: any) {
          console.error('[CUPS] Office 转换失败:', convertError);
          return {
            success: false,
            message: 'Office 文档转换失败',
            error: convertError.message
          };
        }
      }

      return await this.executePrint(fileToPrint, options);
    } catch (error: any) {
      console.error('[CUPS] 打印失败:', error);
      return {
        success: false,
        message: '打印失败',
        error: error.message || String(error)
      };
    } finally {
      if (convertedPdfPath) {
        try {
          await unlinkAsync(convertedPdfPath);
          console.log(`[CUPS] 已清理转换的PDF文件: ${convertedPdfPath}`);
        } catch {
          // 忽略清理失败
        }
      }
    }
  }

  // ============================================================
  // 任务管理
  // ============================================================

  async cancelJob(jobId: string): Promise<boolean> {
    try {
      await execAsync(`cancel ${jobId}`);
      console.log(`[CUPS] 任务已取消: ${jobId}`);
      return true;
    } catch (error: any) {
      console.error(`[CUPS] 取消任务失败 (${jobId}):`, error.message);
      return false;
    }
  }

  async getJobStatus(jobId: string): Promise<string | null> {
    try {
      const { stdout } = await execAsync(`lpstat -l -o ${jobId}`);
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * 获取所有打印任务。
   * 适配中/英文 CUPS 输出格式。
   */
  async getAllJobs(): Promise<Array<{ id: string; status: string; name?: string }>> {
    try {
      const { stdout } = await execAsync('lpstat -o');
      const jobs: Array<{ id: string; status: string; name?: string }> = [];
      const lines = stdout.trim().split('\n');

      for (const line of lines) {
        if (!line.trim()) continue;

        // 英文格式: printer-name user-id job-id size date-time status
        // 如: HP_LaserJet root 123 1024 Mon 01 Jan 2025 12:00:00 PM CST pending
        const enMatch = line.match(/^(\S+)\s+(\S+)\s+(\d+)\s+.*?(pending|processing|held|completed|canceled)/i);
        if (enMatch) {
          jobs.push({
            id: `${enMatch[1]}-${enMatch[3]}`,
            name: enMatch[2],
            status: enMatch[4]
          });
          continue;
        }

        // 中文格式: HP_LaserJet-123 用户名 1024 周一 ...
        const cnMatch = line.match(/^(\S+)-(\d+)\s+/);
        if (cnMatch) {
          const id = `${cnMatch[1]}-${cnMatch[2]}`;
          const isPending = line.includes('排队') || line.includes('pending');
          const isProcessing = line.includes('打印中') || line.includes('processing');
          const isHeld = line.includes('保持') || line.includes('held');
          let status = 'pending';
          if (isProcessing) status = 'processing';
          else if (isHeld) status = 'held';

          jobs.push({ id, status });
          continue;
        }

        // 简单格式: job-id printer size date status
        const simpleMatch = line.match(/^(\S+-\d+)\s+\S+\s+\d+\s+/);
        if (simpleMatch) {
          jobs.push({ id: simpleMatch[1], status: 'pending' });
        }
      }

      return jobs;
    } catch {
      return [];
    }
  }
}

export default CUPSPrintService;
