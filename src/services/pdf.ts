import { PDFDocument, degrees, RotationTypes } from 'pdf-lib';
import * as fs from 'fs';
import * as path from 'path';

export interface DuplexPrintInfo {
  totalPages: number;
  isOdd: boolean;
  oddPagesPath: string;
  evenPagesPath: string;
  needsBlankPage: boolean;
}

export class PDFService {
  private tempDir: string;

  constructor(tempDir: string = '/tmp/koishi-print') {
    this.tempDir = tempDir;
  }

  async ensureTempDir(): Promise<void> {
    try {
      if (!fs.existsSync(this.tempDir)) {
        await fs.promises.mkdir(this.tempDir, { recursive: true });
        console.log(`[PDF] 临时目录已就绪: ${this.tempDir}`);
      }
    } catch (error) {
      console.error('[PDF] 创建临时目录失败:', error);
      throw new Error(`无法创建临时目录 ${this.tempDir}: ${(error as Error).message}`);
    }
  }

  async getPageCount(pdfPath: string): Promise<number> {
    try {
      const pdfBytes = await fs.promises.readFile(pdfPath);
      const pdfDoc = await PDFDocument.load(pdfBytes);
      return pdfDoc.getPageCount();
    } catch (error) {
      console.error('[PDF] 获取页数失败:', error);
      return 0;
    }
  }

  private async prepareWriteEnvironment(): Promise<void> {
    try {
      if (!fs.existsSync(this.tempDir)) {
        await fs.promises.mkdir(this.tempDir, { recursive: true });
        console.log(`[PDF] 临时目录已创建: ${this.tempDir}`);
      }

      const testFile = path.join(this.tempDir, `.write_test_${Date.now()}`);
      await fs.promises.writeFile(testFile, 'test');
      await fs.promises.unlink(testFile);
    } catch (error: any) {
      console.error(`[PDF] 临时目录不可写: ${this.tempDir}`, error.message);
      throw new Error(
        `PDF服务临时目录不可用: ${this.tempDir}\n` +
        `原因: ${error.message}\n` +
        `请检查目录权限和磁盘空间`
      );
    }
  }

  async splitOddEven(pdfPath: string, baseName: string): Promise<DuplexPrintInfo | null> {
    await this.prepareWriteEnvironment();
    try {
      const pdfBytes = await fs.promises.readFile(pdfPath);
      const pdfDoc = await PDFDocument.load(pdfBytes);
      const totalPages = pdfDoc.getPageCount();

      console.log(`[PDF] 总页数: ${totalPages}`);

      if (totalPages <= 1) {
        return null;
      }

      const oddDoc = await PDFDocument.create();
      const evenDoc = await PDFDocument.create();

      const oddIndices: number[] = [];
      const evenIndices: number[] = [];

      for (let i = 0; i < totalPages; i++) {
        if ((i + 1) % 2 === 1) {
          oddIndices.push(i);
        } else {
          evenIndices.push(i);
        }
      }

      console.log(`[PDF] 奇数页索引: ${oddIndices.join(', ')}`);
      console.log(`[PDF] 偶数页索引: ${evenIndices.join(', ')}`);

      if (oddIndices.length > 0) {
        const oddPages = await oddDoc.copyPages(pdfDoc, oddIndices);
        oddPages.forEach(page => oddDoc.addPage(page));
      }

      if (evenIndices.length > 0) {
        const evenPages = await evenDoc.copyPages(pdfDoc, evenIndices);
        evenPages.forEach(page => evenDoc.addPage(page));
      }

      const isOdd = totalPages % 2 === 1;

      const timestamp = Date.now();
      const oddPath = path.join(this.tempDir, `${timestamp}_${baseName}_odd.pdf`);
      const evenPath = path.join(this.tempDir, `${timestamp}_${baseName}_even.pdf`);

      const oddBytes = await oddDoc.save();
      const evenBytes = await evenDoc.save();

      await fs.promises.writeFile(oddPath, oddBytes);
      await fs.promises.writeFile(evenPath, evenBytes);

      console.log(`[PDF] 奇数页文件: ${oddPath}`);
      console.log(`[PDF] 偶数页文件: ${evenPath}`);

      return {
        totalPages,
        isOdd,
        oddPagesPath: oddPath,
        evenPagesPath: evenPath,
        needsBlankPage: isOdd
      };
    } catch (error) {
      console.error('[PDF] 分离奇偶页失败:', error);
      return null;
    }
  }

  async createBlankPage(): Promise<string> {
    await this.prepareWriteEnvironment();
    const blankDoc = await PDFDocument.create();
    blankDoc.addPage([595.28, 841.89]);
    const blankBytes = await blankDoc.save();
    const blankPath = path.join(this.tempDir, `${Date.now()}_blank.pdf`);
    await fs.promises.writeFile(blankPath, blankBytes);
    return blankPath;
  }

  async reversePages(pdfPath: string): Promise<string> {
    await this.prepareWriteEnvironment();
    try {
      const pdfBytes = await fs.promises.readFile(pdfPath);
      const pdfDoc = await PDFDocument.load(pdfBytes);
      const totalPages = pdfDoc.getPageCount();

      const newDoc = await PDFDocument.create();
      const pageIndices: number[] = [];

      for (let i = totalPages - 1; i >= 0; i--) {
        pageIndices.push(i);
      }

      const pages = await newDoc.copyPages(pdfDoc, pageIndices);
      pages.forEach(page => newDoc.addPage(page));

      const newBytes = await newDoc.save();
      const newPath = path.join(this.tempDir, `${Date.now()}_reversed.pdf`);
      await fs.promises.writeFile(newPath, newBytes);

      console.log(`[PDF] 逆序文件: ${newPath}`);
      return newPath;
    } catch (error) {
      console.error('[PDF] 逆序失败:', error);
      return pdfPath;
    }
  }

  /**
   * 旋转 PDF 所有页面。
   *
   * pdf-lib 的 page.getRotation() 返回 Rotation 对象，
   * 其 .angle 属性包含角度数值（0/90/180/270）。
   */
  async rotatePages(pdfPath: string, rotationDegrees: number = 180): Promise<string> {
    await this.prepareWriteEnvironment();
    try {
      const pdfBytes = await fs.promises.readFile(pdfPath);
      const pdfDoc = await PDFDocument.load(pdfBytes);
      const pages = pdfDoc.getPages();

      pages.forEach(page => {
        const rotation = page.getRotation();
        // pdf-lib Rotation 对象兼容两种访问方式：
        // 直接取 .angle 属性，或作为 number 使用
        const currentAngle: number = rotation.angle;
        const newAngle = (currentAngle + rotationDegrees) % 360;
        page.setRotation(degrees(newAngle));
      });

      const newBytes = await pdfDoc.save();
      const newPath = path.join(this.tempDir, `${Date.now()}_rotated.pdf`);
      await fs.promises.writeFile(newPath, newBytes);

      console.log(`[PDF] 旋转文件: ${newPath}`);
      return newPath;
    } catch (error) {
      console.error('[PDF] 旋转失败:', error);
      return pdfPath;
    }
  }

  isPdfFile(filename: string, mimeType?: string): boolean {
    if (mimeType === 'application/pdf') return true;
    const ext = path.extname(filename).toLowerCase();
    return ext === '.pdf';
  }
}

export default PDFService;
