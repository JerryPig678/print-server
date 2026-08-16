#!/bin/bash
# 
# 宝塔面板启动脚本
# 用于在启动前进行环境检查
#

PROJECT_DIR="/www/wwwroot/print-server"
LOG_DIR="$PROJECT_DIR/logs"

echo "========================================"
echo "  Print Server 启动脚本"
echo "========================================"

cd "$PROJECT_DIR" || exit 1

# 创建日志目录
if [ ! -d "$LOG_DIR" ]; then
    echo "[INFO] 创建日志目录..."
    mkdir -p "$LOG_DIR"
fi

# 检查 node_modules
if [ ! -d "node_modules" ]; then
    echo "[INFO] 安装依赖..."
    npm install --production
fi

# 检查编译输出
if [ ! -f "dist/index.js" ]; then
    echo "[INFO] 编译项目..."
    npm run build
fi

# 检查端口是否被占用
PORT=${PORT:-3000}
if netstat -tuln 2>/dev/null | grep -q ":$PORT "; then
    echo "[WARN] 端口 $PORT 已被占用，尝试释放..."
    fuser -k $PORT/tcp 2>/dev/null
    sleep 1
fi

echo "[INFO] 启动服务..."
echo "[INFO] 项目目录: $PROJECT_DIR"
echo "[INFO] 监听端口: $PORT"
echo "========================================"

# 启动服务
exec node dist/index.js
