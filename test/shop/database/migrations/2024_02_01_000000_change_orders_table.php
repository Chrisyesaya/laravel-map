<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {

        Schema::table('orders', function (Blueprint $table) {
            $table->renameColumn('state', 'status');
            $table->dropColumn('memo');
            $table->foreignId('coupon_id')->nullable();
            $table->timestamp('paid_at')->nullable();
        });
        Schema::create('coupons', function (Blueprint $table) {
            $table->id();
            $table->string('code')->unique();
            $table->unsignedTinyInteger('percent');
            $table->unsignedInteger('used')->default(0);
        });
        Schema::create('activity', function (Blueprint $table) {
            $table->id();
            $table->nullableMorphs('subject');
            $table->string('action');
            $table->timestamp('created_at')->useCurrent();
        });
        Schema::create('tags', function (Blueprint $table) {
            $table->id();
            $table->string('label');
        });
        Schema::create('product_tag', function (Blueprint $table) {
            $table->foreignId('product_id')->constrained();
            $table->foreignId('tag_id')->constrained();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('should_be_ignored');
    }
};
