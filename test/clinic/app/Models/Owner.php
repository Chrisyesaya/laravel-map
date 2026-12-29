<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;

class Owner extends Model
{
    use SoftDeletes;

    protected $fillable = ['branch_id', 'name', 'email', 'phone'];

    public function branch() { return $this->belongsTo(Branch::class); }
    public function pets() { return $this->hasMany(Pet::class); }
}
