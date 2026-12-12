#!/bin/bash
set -e

# Always run from the project directory, no matter where the script is invoked
cd "$(dirname "$0")"

echo "=========================================="
echo "  Deploying GitHub Autopsy Update         "
echo "=========================================="

echo "1. Pulling latest code from GitHub..."
git pull --ff-only

echo "2. Validating Docker Compose configuration..."
docker compose config --quiet

echo "3. Rebuilding and waiting for healthy containers..."
docker compose up --build -d --wait --wait-timeout 180

echo "4. Cleaning up old build images..."
docker image prune -f

echo "5. Checking container status..."
docker compose ps

echo "=========================================="
echo "  Deployment completed successfully!      "
echo "=========================================="
