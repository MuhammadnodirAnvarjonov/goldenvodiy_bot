const { DataTypes, Model } = require('sequelize');
const sequelize = require('../db');

// Bemor botda tanlagan tekshiruv natijasini PDF qilib yuborish so'rovlari navbati.
// Bot qator qo'shadi, klinikadagi backend (src/cron/bot-result-worker.js) uni bajaradi.
// source: 'live' | 'arxiv';  status: pending -> processing -> done | failed,  pending -> expired
// Vaqtlar — bazaning UNIX_TIMESTAMP() i (bot va backend soatlari farq qilishi mumkin).
class BotResultRequestModel extends Model {}

BotResultRequestModel.init({
    id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true,
        allowNull: false
    },
    patient_id: {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    chat_id: {
        type: DataTypes.BIGINT,
        allowNull: false
    },
    reg_ins_id: {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    source: {
        type: DataTypes.STRING(10),
        allowNull: false,
        defaultValue: 'live'
    },
    status: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: 'pending'
    },
    error: {
        type: DataTypes.STRING(255),
        allowNull: true
    },
    wait_msg_id: {
        type: DataTypes.BIGINT,
        allowNull: true
    },
    created_at: {
        type: DataTypes.INTEGER,
        allowNull: false
    },
    started_at: {
        type: DataTypes.INTEGER,
        allowNull: true
    },
    done_at: {
        type: DataTypes.INTEGER,
        allowNull: true
    }
}, {
    sequelize,
    modelName: 'bot_result_request',
    tableName: 'bot_result_request',
    timestamps: false
});

module.exports = BotResultRequestModel;
