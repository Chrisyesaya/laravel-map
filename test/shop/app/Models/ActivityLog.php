<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Foundation\Auth\User as Authenticatable;

class ActivityLog extends Model
{
    protected $table = 'activity';
    public $timestamps = false;
    protected $guarded = [];
}
