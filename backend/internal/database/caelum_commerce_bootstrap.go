package database

import (
	"errors"
	"fmt"
	"time"

	"gorm.io/gorm"
)

type commerceSchemaMigration schemaMigration

func (commerceSchemaMigration) TableName() string { return "caelum_commerce_schema_migrations" }

// caelumCommerceMigrations 维护独立电商扩展迁移序列（v1~v7 由 CE-012 填充），
// 不占用上游 schema_migrations 或 yingce_schema_migrations 版本号。
var caelumCommerceMigrations = []migration{}

func migrateCaelumCommerceSchema(tx *gorm.DB) error {
	if err := tx.AutoMigrate(&commerceSchemaMigration{}); err != nil {
		return fmt.Errorf("初始化电商迁移记录：%w", err)
	}
	for _, item := range caelumCommerceMigrations {
		var record commerceSchemaMigration
		err := tx.First(&record, "version = ?", item.version).Error
		if err == nil {
			if err := validateMigrationRecord(schemaMigration(record), item); err != nil {
				return err
			}
			continue
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return fmt.Errorf("读取电商迁移 %d：%w", item.version, err)
		}
		if err := item.apply(tx); err != nil {
			return fmt.Errorf("执行电商迁移 %d（%s）：%w", item.version, item.name, err)
		}
		applied := commerceSchemaMigration{
			Version:   item.version,
			Name:      item.name,
			Checksum:  item.checksum,
			AppliedAt: time.Now().UTC(),
		}
		if err := tx.Create(&applied).Error; err != nil {
			return fmt.Errorf("记录电商迁移 %d：%w", item.version, err)
		}
	}
	return nil
}

func readCaelumCommerceSchemaStatus(db *gorm.DB) (current int64, expected int64, ready bool, err error) {
	expected = int64(len(caelumCommerceMigrations))
	if !db.Migrator().HasTable(&commerceSchemaMigration{}) {
		return 0, expected, expected == 0, nil
	}
	if err := db.Model(&commerceSchemaMigration{}).Select("COALESCE(MAX(version), 0)").Scan(&current).Error; err != nil {
		return 0, expected, false, fmt.Errorf("读取电商数据库结构版本：%w", err)
	}
	var count int64
	if err := db.Model(&commerceSchemaMigration{}).Count(&count).Error; err != nil {
		return current, expected, false, fmt.Errorf("读取电商数据库迁移数量：%w", err)
	}
	if count > expected {
		return current, expected, false, fmt.Errorf("电商数据库迁移记录数量异常：当前 %d，程序期望 %d", count, expected)
	}
	for _, item := range caelumCommerceMigrations {
		var row commerceSchemaMigration
		if err := db.First(&row, "version = ?", item.version).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				if item.version <= current {
					return current, expected, false, fmt.Errorf("电商数据库缺少迁移记录 %d（%s）", item.version, item.name)
				}
				continue
			}
			return current, expected, false, fmt.Errorf("读取电商迁移 %d：%w", item.version, err)
		}
		if err := validateMigrationRecord(schemaMigration(row), item); err != nil {
			return current, expected, false, err
		}
	}
	if count != expected {
		return current, expected, false, nil
	}
	return current, expected, true, nil
}
