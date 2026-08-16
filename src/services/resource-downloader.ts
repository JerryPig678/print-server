/**
 * 资源下载服务模块
 *
 * 使用策略模式将不同 URL 格式的下载逻辑分离为独立的策略类，
 * 通过 ResourceDownloader 统一对外提供下载服务。
 *
 * 支持的 URL 格式:
 * - base64://  - Base64 编码数据
 * - data:      - Data URL 格式
 * - file://    - 本地文件路径
 * - http://    - HTTP 网络资源
 * - https://   - HTTPS 网络资源
 */

import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import axios from 'axios';

const writeFileAsync = promisify(fs.writeFile);
const unlinkAsync = promisify(fs.unlink);
const mkdirAsync = promisify(fs.mkdir);
const openAsync = promisify(fs.open);
const readAsync = promisify(fs.read);
const closeAsync = promisify(fs.close);

// ============================================================
// 策略接口
// ============================================================

interface ResourceDownloadStrategy {
  /** 判断该策略是否能处理给定的 URL */
  canHandle(url: string): boolean;
  /** 下载资源到指定路径 */
  download(url: string, targetPath: string, filename: string): Promise<void>;
}

// ============================================================
// 具体策略实现
// ============================================================

class Base64ResourceDownloadStrategy implements ResourceDownloadStrategy {
  canHandle(url: string): boolean {
    return url.startsWith('base64://');
  }

  async download(url: string, targetPath: string, _filename: string): Promise<void> {
    const base64Data = url.substring(9);
    const buffer = Buffer.from(base64Data, 'base64');
    await writeFileAsync(targetPath, buffer);
    console.log(`[ResourceDownloader] Base64数据已保存, 大小: ${buffer.length} bytes`);
  }
}

class DataUrlResourceDownloadStrategy implements ResourceDownloadStrategy {
  canHandle(url: string): boolean {
    return url.startsWith('data:');
  }

  async download(url: string, targetPath: string, _filename: string): Promise<void> {
    // 匹配 data:mime;base64,payload 或 data:mime,payload
    const base64Match = url.match(/^data:[^;]*;base64,(.+)$/);
    if (base64Match) {
      const buffer = Buffer.from(base64Match[1], 'base64');
      await writeFileAsync(targetPath, buffer);
      console.log(`[ResourceDownloader] Data URL (base64)已保存, 大小: ${buffer.length} bytes`);
      return;
    }

    // 纯文本 data URL: data:mime,content
    const textMatch = url.match(/^data:[^,]*,?(.+)$/);
    if (textMatch) {
      const buffer = Buffer.from(decodeURIComponent(textMatch[1]), 'utf-8');
      await writeFileAsync(targetPath, buffer);
      console.log(`[ResourceDownloader] Data URL (text)已保存, 大小: ${buffer.length} bytes`);
      return;
    }

    throw new Error('无效的 Data URL 格式');
  }
}

class FileResourceDownloadStrategy implements ResourceDownloadStrategy {
  canHandle(url: string): boolean {
    return url.startsWith('file://');
  }

  async download(url: string, targetPath: string, _filename: string): Promise<void> {
    const filePath = decodeURIComponent(url.substring(7));
    console.log(`[ResourceDownloader] 本地文件路径: ${filePath}`);

    if (!fs.existsSync(filePath)) {
      throw new Error(`本地文件不存在: ${filePath}`);
    }

    await fs.promises.copyFile(filePath, targetPath);
    console.log(`[ResourceDownloader] 本地文件已复制`);
  }
}

class HttpResourceDownloadStrategy implements ResourceDownloadStrategy {
  canHandle(url: string): boolean {
    return url.startsWith('http://') || url.startsWith('https://');
  }

  async download(url: string, targetPath: string, filename: string): Promise<void> {
    console.log(`[ResourceDownloader] 开始 HTTP 下载: ${url}`);

    try {
      const response = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 60000,
        maxContentLength: 100 * 1024 * 1024,
        maxRedirects: 5,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept': '*/*'
        }
      });

      const buffer = Buffer.from(response.data);
      console.log(`[ResourceDownloader] HTTP下载完成, 大小: ${buffer.length} bytes, 状态码: ${response.status}`);

      const preview = buffer.slice(0, Math.min(100, buffer.length)).toString('hex');
      console.log(`[ResourceDownloader] 文件前100字节(hex): ${preview}`);

      await writeFileAsync(targetPath, buffer);

      const fileStats = fs.statSync(targetPath);
      console.log(`[ResourceDownloader] 文件已保存: ${targetPath}, 大小: ${fileStats.size} bytes`);

      await this.validateOfficeFile(targetPath, buffer, filename);
    } catch (downloadError: any) {
      console.error(`[ResourceDownloader] HTTP 下载失败: ${downloadError.message}`);
      throw new Error(`下载文件失败: ${downloadError.message}`);
    }
  }

  /**
   * 校验 Office 文件格式（异步版本）。
   * 对 .docx/.xlsx 文件检查 ZIP 头，避免下载到非 Office 内容。
   */
  private async validateOfficeFile(filePath: string, buffer: Buffer, filename: string): Promise<void> {
    const ext = filename.toLowerCase();
    if (!ext.endsWith('.docx') && !ext.endsWith('.xlsx')) {
      return;
    }

    let fd: number | undefined;
    try {
      fd = await openAsync(filePath, 'r');
      const headerBuffer = Buffer.alloc(8);
      await readAsync(fd, headerBuffer, 0, 8, 0);

      const isZip = headerBuffer[0] === 0x50 && headerBuffer[1] === 0x4B;
      const isOoxml = isZip && buffer.includes(Buffer.from('[Content_Types]'));

      console.log(`[ResourceDownloader] 文件头检测: ZIP=${isZip}, OOXML=${isOoxml}`);

      if (!isZip) {
        console.error(`[ResourceDownloader] Office 文件格式错误，不是 ZIP 格式`);
        throw new Error('下载的文件不是有效的 Office 文档格式');
      }
    } finally {
      if (fd !== undefined) {
        await closeAsync(fd);
      }
    }
  }
}

// ============================================================
// 策略工厂
// ============================================================

class ResourceDownloadStrategyFactory {
  private strategies: ResourceDownloadStrategy[] = [
    new Base64ResourceDownloadStrategy(),
    new DataUrlResourceDownloadStrategy(),
    new FileResourceDownloadStrategy(),
    new HttpResourceDownloadStrategy()
  ];

  getStrategy(url: string): ResourceDownloadStrategy {
    const strategy = this.strategies.find(s => s.canHandle(url));
    if (!strategy) {
      throw new Error(`不支持的URL格式: ${url.substring(0, 30)}...`);
    }
    return strategy;
  }
}

// ============================================================
// 资源下载服务
// ============================================================

export class ResourceDownloader {
  private tempDir: string;
  private strategyFactory: ResourceDownloadStrategyFactory;

  constructor(tempDir: string = '/tmp/koishi-print') {
    this.tempDir = tempDir;
    this.strategyFactory = new ResourceDownloadStrategyFactory();
  }

  /**
   * 确保临时目录可写
   */
  async ensureTempDir(): Promise<void> {
    try {
      await mkdirAsync(this.tempDir, { recursive: true });
      console.log(`[ResourceDownloader] 临时目录已就绪: ${this.tempDir}`);
    } catch (error) {
      console.error('[ResourceDownloader] 创建临时目录失败:', error);
      throw new Error(`无法创建临时目录 ${this.tempDir}: ${(error as Error).message}`);
    }
  }

  /**
   * 下载资源到临时目录，返回本地文件路径
   */
  async download(url: string, filename: string): Promise<string> {
    await this.prepareWriteEnvironment();

    const safeFilename = this.sanitizeFilename(filename);
    const tempPath = path.join(this.tempDir, `${Date.now()}_${safeFilename}`);

    console.log(`[ResourceDownloader] 下载资源URL类型: ${url.substring(0, 100)}...`);

    const strategy = this.strategyFactory.getStrategy(url);
    await strategy.download(url, tempPath, filename);

    return tempPath;
  }

  /**
   * 获取临时目录路径
   */
  getTempDir(): string {
    return this.tempDir;
  }

  // ============================================================
  // 私有方法
  // ============================================================

  private async prepareWriteEnvironment(): Promise<void> {
    try {
      if (!fs.existsSync(this.tempDir)) {
        await mkdirAsync(this.tempDir, { recursive: true });
        console.log(`[ResourceDownloader] 临时目录已创建: ${this.tempDir}`);
      }

      const testFile = path.join(this.tempDir, `.write_test_${Date.now()}`);
      await writeFileAsync(testFile, 'test');
      await unlinkAsync(testFile);
    } catch (error: any) {
      console.error(`[ResourceDownloader] 临时目录不可写: ${this.tempDir}`, error.message);
      throw new Error(
        `打印服务临时目录不可用: ${this.tempDir}\n` +
        `原因: ${error.message}\n` +
        `请检查:\n` +
        `1. 目录权限是否正确 (chmod 777 ${this.tempDir})\n` +
        `2. 磁盘空间是否充足\n` +
        `3. /tmp 是否被系统清理`
      );
    }
  }

  private sanitizeFilename(filename: string): string {
    return filename
      .replace(/[^\w\s.-]/g, '_')
      .replace(/_{2,}/g, '_')
      .substring(0, 200)
      || 'unnamed_file';
  }
}

export default ResourceDownloader;
