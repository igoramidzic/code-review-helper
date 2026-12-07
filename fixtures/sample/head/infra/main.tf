terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
  }
}

resource "aws_ecs_task_definition" "api" {
  family                   = "parcel-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.task_execution.arn

  container_definitions = jsonencode([
    {
      name      = "api"
      image     = "${var.image_repository}:${var.image_tag}"
      essential = true
      portMappings = [{ containerPort = 8080 }]
      environment = [
        { name = "PORT", value = "8080" },
      ]
      secrets = [
        { name = "DATABASE_URL", valueFrom = aws_secretsmanager_secret.database_url.arn },
        { name = "WEBHOOK_SECRET", valueFrom = aws_secretsmanager_secret.webhook_secret.arn },
      ]
    }
  ])
}

resource "aws_secretsmanager_secret" "database_url" {
  name = "parcel/database-url"
}

resource "aws_secretsmanager_secret" "webhook_secret" {
  name = "parcel/webhook-secret"
}

resource "aws_iam_role" "task_execution" {
  name               = "parcel-api-task-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "read_secrets" {
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [
      aws_secretsmanager_secret.database_url.arn,
      aws_secretsmanager_secret.webhook_secret.arn,
    ]
  }
}

resource "aws_iam_role_policy" "read_secrets" {
  role   = aws_iam_role.task_execution.id
  policy = data.aws_iam_policy_document.read_secrets.json
}
